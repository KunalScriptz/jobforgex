"""Talking to Google for the Gmail connector: OAuth, token encryption, the Gmail REST calls, and
turning a MIME message into plain text.

Read-only by design: the only scope requested is gmail.readonly, so JobForge can never send,
delete or label mail. Refresh tokens are encrypted at rest (Fernet, key from GMAIL_TOKEN_KEY or
derived from JWT_SECRET); access tokens are never stored.
"""
from __future__ import annotations

import base64
import html
import re
from datetime import datetime, timedelta, timezone
from email.utils import getaddresses, parsedate_to_datetime
from urllib.parse import urlencode, urlsplit, urlunsplit

import httpx
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from jose import JWTError, jwt

from app.config import settings

GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly"
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
API = "https://gmail.googleapis.com/gmail/v1/users/me"
CALLBACK_PATH = "/api/v1/gmail/callback"
STATE_TTL = timedelta(minutes=15)
TIMEOUT = httpx.Timeout(20.0, connect=10.0)


class GmailAuthError(Exception):
    """Google refused the refresh token (revoked, expired, or the app lost access)."""


class GmailApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(f"Gmail API {status}: {message}")
        self.status = status


# --------------------------------------------------------------------------- config
def configured() -> bool:
    return bool(settings.GOOGLE_CLIENT_ID and settings.GOOGLE_CLIENT_SECRET)


def redirect_uri() -> str:
    """GMAIL_REDIRECT_URI, else the sign-in callback's scheme and host with our own path."""
    if settings.GMAIL_REDIRECT_URI:
        return settings.GMAIL_REDIRECT_URI
    parts = urlsplit(settings.GOOGLE_REDIRECT_URI)
    return urlunsplit((parts.scheme, parts.netloc, CALLBACK_PATH, "", ""))


# --------------------------------------------------------------------------- token encryption
def _fernet() -> Fernet:
    secret = (settings.GMAIL_TOKEN_KEY or settings.JWT_SECRET).encode()
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=b"jobforge-gmail-refresh-token").derive(secret)
    return Fernet(base64.urlsafe_b64encode(key))


def encrypt_token(token: str) -> str:
    return _fernet().encrypt(token.encode()).decode()


def decrypt_token(blob: str) -> str:
    try:
        return _fernet().decrypt(blob.encode()).decode()
    except InvalidToken as e:  # key changed: treat like a revoked token, the user reconnects
        raise GmailAuthError("stored token can't be decrypted (key changed)") from e


# --------------------------------------------------------------------------- OAuth
def make_state(user_id: str, workspace_id: str) -> str:
    exp = datetime.now(timezone.utc) + STATE_TTL
    return jwt.encode(
        {"sub": user_id, "ws": workspace_id, "typ": "gmail_connect", "exp": exp},
        settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM,
    )


def read_state(state: str) -> tuple[str, str] | None:
    """(user_id, workspace_id) from a state we issued, or None if forged/expired/other purpose."""
    try:
        data = jwt.decode(state, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])
    except JWTError:
        return None
    if data.get("typ") != "gmail_connect" or not data.get("sub") or not data.get("ws"):
        return None
    return str(data["sub"]), str(data["ws"])


def consent_url(state: str) -> str:
    params = {
        "client_id": settings.GOOGLE_CLIENT_ID,
        "redirect_uri": redirect_uri(),
        "response_type": "code",
        "scope": GMAIL_SCOPE,
        "access_type": "offline",  # we need a refresh token for background syncs
        # select_account: the mailbox to watch need not be the JobForge login, so always ask.
        # consent: Google only re-issues a refresh token on a fresh consent.
        "prompt": "select_account consent",
        "include_granted_scopes": "true",
        "state": state,
    }
    return f"{AUTH_URL}?{urlencode(params)}"


async def exchange_code(code: str) -> dict:
    async with httpx.AsyncClient(timeout=TIMEOUT) as client:
        r = await client.post(TOKEN_URL, data={
            "code": code,
            "client_id": settings.GOOGLE_CLIENT_ID,
            "client_secret": settings.GOOGLE_CLIENT_SECRET,
            "redirect_uri": redirect_uri(),
            "grant_type": "authorization_code",
        })
    if r.status_code != 200:
        raise GmailAuthError(f"code exchange failed ({r.status_code})")
    return r.json()


async def refresh_access_token(refresh_token: str) -> str:
    async with httpx.AsyncClient(timeout=TIMEOUT) as client:
        r = await client.post(TOKEN_URL, data={
            "refresh_token": refresh_token,
            "client_id": settings.GOOGLE_CLIENT_ID,
            "client_secret": settings.GOOGLE_CLIENT_SECRET,
            "grant_type": "refresh_token",
        })
    if r.status_code in (400, 401):
        raise GmailAuthError("Google refused the saved access: reconnect Gmail")
    if r.status_code != 200:
        raise GmailApiError(r.status_code, "token refresh failed")
    return r.json()["access_token"]


async def revoke(token: str) -> None:
    """Best effort: the connection is deleted either way."""
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            await client.post(REVOKE_URL, data={"token": token})
    except httpx.HTTPError:
        pass


# --------------------------------------------------------------------------- Gmail REST
class GmailClient:
    """The handful of Gmail calls the sync needs. One instance per sync run."""

    def __init__(self, access_token: str, client: httpx.AsyncClient | None = None):
        self._client = client or httpx.AsyncClient(timeout=TIMEOUT)
        self._headers = {"Authorization": f"Bearer {access_token}"}

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _get(self, path: str, params: list[tuple[str, str]] | dict | None = None) -> dict:
        for attempt in range(3):
            r = await self._client.get(f"{API}{path}", headers=self._headers, params=params)
            if r.status_code == 200:
                return r.json()
            if r.status_code in (429, 500, 502, 503) and attempt < 2:
                import asyncio

                await asyncio.sleep(1.5 * (attempt + 1))
                continue
            if r.status_code == 401:
                raise GmailAuthError("access token rejected")
            raise GmailApiError(r.status_code, r.text[:200])
        raise GmailApiError(503, "retries exhausted")

    async def profile(self) -> dict:
        return await self._get("/profile")

    async def list_message_ids(self, query: str, limit: int) -> list[str]:
        ids: list[str] = []
        token = None
        while len(ids) < limit:
            params = {"q": query, "maxResults": str(min(100, limit - len(ids)))}
            if token:
                params["pageToken"] = token
            data = await self._get("/messages", params)
            ids += [m["id"] for m in data.get("messages", [])]
            token = data.get("nextPageToken")
            if not token:
                break
        return ids[:limit]

    async def history_message_ids(self, start_history_id: str, limit: int) -> tuple[list[str], str | None]:
        """Messages added since the cursor, newest cursor. Raises GmailApiError(404) when the
        cursor is too old (Gmail keeps about a week of history)."""
        ids: list[str] = []
        token = None
        latest = None
        while len(ids) < limit:
            params = {"startHistoryId": start_history_id, "historyTypes": "messageAdded", "maxResults": "500"}
            if token:
                params["pageToken"] = token
            data = await self._get("/history", params)
            latest = data.get("historyId") or latest
            for h in data.get("history", []):
                for added in h.get("messagesAdded", []):
                    msg = added.get("message", {})
                    labels = set(msg.get("labelIds", []))
                    if labels & SKIP_LABELS:
                        continue
                    if msg.get("id") and msg["id"] not in ids:
                        ids.append(msg["id"])
            token = data.get("nextPageToken")
            if not token:
                break
        return ids[:limit], latest

    async def message_metadata(self, message_id: str) -> dict:
        return await self._get(
            f"/messages/{message_id}",
            [("format", "metadata"), ("metadataHeaders", "From"), ("metadataHeaders", "Subject"),
             ("metadataHeaders", "Date")],
        )

    async def message_full(self, message_id: str) -> dict:
        return await self._get(f"/messages/{message_id}", {"format": "full"})


# Labels whose messages are never job replies worth reading.
SKIP_LABELS = frozenset({"SENT", "DRAFT", "SPAM", "TRASH", "CHAT", "CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL"})


# --------------------------------------------------------------------------- parsing
def header(msg: dict, name: str) -> str:
    for h in (msg.get("payload") or {}).get("headers", []) or []:
        if str(h.get("name", "")).lower() == name.lower():
            return str(h.get("value", ""))
    return ""


def parse_from(value: str) -> tuple[str, str]:
    """('Priya at Acme', 'priya@acme.com') from a From header."""
    pairs = getaddresses([value or ""])
    if not pairs:
        return "", ""
    name, addr = pairs[0]
    return name.strip().strip('"')[:200], addr.strip().lower()[:320]


def received_at(msg: dict) -> datetime | None:
    raw = msg.get("internalDate")
    if raw and str(raw).isdigit():
        return datetime.fromtimestamp(int(raw) / 1000, tz=timezone.utc)
    try:
        dt = parsedate_to_datetime(header(msg, "Date"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError, IndexError):
        return None


def _decode(data: str) -> str:
    try:
        return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4)).decode("utf-8", errors="replace")
    except (ValueError, TypeError):
        return ""


_TAG_RE = re.compile(r"<[^>]+>")
_BLOCK_RE = re.compile(r"</?(p|div|br|tr|li|h\d|table)[^>]*>", re.IGNORECASE)
_DROP_RE = re.compile(r"<(script|style|head)[^>]*>.*?</\1>", re.IGNORECASE | re.DOTALL)


def html_to_text(markup: str) -> str:
    text = _DROP_RE.sub(" ", markup)
    # Keep link targets: a job email's link is often the only place the posting URL appears.
    text = re.sub(r'<a\s[^>]*href="([^"]+)"[^>]*>(.*?)</a>', r"\2 (\1)", text, flags=re.IGNORECASE | re.DOTALL)
    text = _BLOCK_RE.sub("\n", text)
    text = html.unescape(_TAG_RE.sub(" ", text))
    return text


def _walk(part: dict, plain: list[str], rich: list[str]) -> None:
    mime = str(part.get("mimeType", "")).lower()
    data = (part.get("body") or {}).get("data")
    if data and mime == "text/plain":
        plain.append(_decode(data))
    elif data and mime == "text/html":
        rich.append(_decode(data))
    for child in part.get("parts", []) or []:
        _walk(child, plain, rich)


_QUOTE_START = re.compile(r"^\s*(On .{5,200}wrote:|-{2,}\s*Original Message|From: .+@.+)\s*$", re.IGNORECASE)


def message_text(msg: dict, limit: int = 1500) -> str:
    """Readable body text: text/plain when present, else de-tagged HTML; quoted history dropped,
    whitespace collapsed, cut to `limit` characters."""
    plain: list[str] = []
    rich: list[str] = []
    _walk(msg.get("payload") or {}, plain, rich)
    text = "\n".join(plain) if any(p.strip() for p in plain) else "\n".join(html_to_text(r) for r in rich)
    lines = []
    for line in text.splitlines():
        if _QUOTE_START.match(line):
            break
        if line.lstrip().startswith(">"):
            continue
        lines.append(line)
    text = re.sub(r"[ \t\u00a0]+", " ", "\n".join(lines))
    text = re.sub(r"\n\s*\n+", "\n", text).strip()
    return text[:limit] or str(msg.get("snippet", ""))[:limit]
