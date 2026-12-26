"""Gmail sync: read new job emails, let the AI sort them, and update the board.

One run per connection (Celery, every 15 minutes, plus "Sync now"):

1. Which messages: the first run backfills GMAIL_BACKFILL_DAYS with a Gmail search that already
   skips promotions/social/sent and needs a job word; later runs ask Gmail's history API only for
   messages added since the last cursor (falling back to a short search when the cursor expired).
2. Cheap filter first: headers only (From/Subject/snippet), job keywords or a known applicant-
   tracking sender. Only those bodies are downloaded, trimmed to ~1,500 characters.
3. AI in batches (gmail_triage, structured output) with the tracked jobs that plausibly match
   each batch. Email text is untrusted: delimited, and every id in the reply is checked against
   the batch and the workspace.
4. Decide per email (`decide`): a confident update to a tracked job moves the card through
   job_state.change_status(actor="gmail"), which only allows forward moves (or rejected) and never
   touches saved/closed cards; anything less certain waits for review; jobs not on the board
   become suggestions. Every job email is kept for the job's timeline; bodies are never stored.

Gmail reads and AI batches run a few at a time, but verdicts are always applied oldest first.

The workspace's monthly AI cap is checked before every group of batches and runs are capped
(GMAIL_AI_MAX_PER_RUN); what doesn't fit waits as `pending` for the next run.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.admin import AIFailureLog
from app.models.gmail import (
    GMAIL_ACTIVE, GMAIL_ERROR, GMAIL_REVOKED,
    SIGNAL_APPLIED, SIGNAL_IGNORED, SIGNAL_LOGGED, SIGNAL_PENDING, SIGNAL_REVIEW, SIGNAL_SUGGESTED,
    EmailSignal, GmailConnection,
)
from app.models.job import Job, JobStatus
from app.services import ai as ai_service
from app.services import gmail_api, job_state, llm

logger = logging.getLogger(__name__)

BATCH_SIZE = 8
PARALLEL_BATCHES = 4  # AI calls in flight at once
PARALLEL_READS = 8  # Gmail calls in flight at once (its per-user quota is about 50 message reads a second)
BODY_CHARS = 1500
MAX_JOBS_IN_PROMPT = 30
MAX_LIST = 400  # messages looked at per run, before the keyword filter
INCREMENTAL_FALLBACK_DAYS = 3

KIND_STATUS = {
    "rejection": JobStatus.REJECTED.value,
    "next_step": JobStatus.SCREENING.value,
    "interview": JobStatus.INTERVIEW.value,
    "offer": JobStatus.OFFER.value,
}
JOB_KINDS = frozenset(KIND_STATUS) | {"applied_confirmation", "new_job"}

JOB_WORDS = (
    "application", "applied", "applying", "interview", "candidate", "candidacy", "position", "role",
    "opportunity", "offer", "unfortunately", "next steps", "next step", "assessment", "recruiter",
    "recruiting", "hiring", "job", "career", "talent", "shortlisted", "screening",
)
SEARCH_WORDS = " OR ".join(f'"{w}"' if " " in w else w for w in JOB_WORDS)
_JOB_WORD_RE = re.compile(r"\b(" + "|".join(re.escape(w) for w in JOB_WORDS) + r")s?\b", re.IGNORECASE)
# Applicant-tracking systems and job sites that send application mail on employers' behalf.
ATS_SENDERS = re.compile(
    r"(greenhouse|lever\.co|ashbyhq|workday|myworkday|smartrecruiters|icims|jobvite|taleo|"
    r"successfactors|workable|breezy|recruitee|bamboohr|teamtailor|personio|jazzhr|rippling|"
    r"naukri|instahyre|wellfound|hirist|iimjobs|indeed|linkedin|glassdoor|foundit|cutshort)",
    re.IGNORECASE,
)
# Bulk job alerts: many jobs, no reply about the candidate's own application.
ALERT_SENDERS = re.compile(r"(jobalerts?|job-alerts?|alerts?@|jobs-noreply@linkedin|digest|newsletter)", re.IGNORECASE)


def backfill_query(days: int) -> str:
    return f"newer_than:{days}d -in:sent -in:chats -category:promotions -category:social ({SEARCH_WORDS})"


def looks_job_related(subject: str, snippet: str, from_value: str) -> bool:
    """Header-level filter, before any body is downloaded."""
    if ALERT_SENDERS.search(from_value or ""):
        return False
    if ATS_SENDERS.search(from_value or ""):
        return True
    return bool(_JOB_WORD_RE.search(f"{subject} {snippet}"))


# --------------------------------------------------------------------------- job matching
_SUFFIX_RE = re.compile(
    r"\b(inc|incorporated|llc|ltd|limited|pvt|private|plc|gmbh|corp|corporation|co|company|"
    r"technologies|technology|tech|labs|solutions|software|systems|services|group|global|india|ai)\b\.?",
    re.IGNORECASE,
)


def company_key(name: str) -> str:
    key = _SUFFIX_RE.sub(" ", (name or "").lower())
    return re.sub(r"[^a-z0-9]+", "", key)


def _haystack(email: "EmailIn") -> str:
    domain = email.from_email.split("@")[-1] if "@" in email.from_email else ""
    raw = f"{email.from_name} {domain} {email.subject} {email.body}".lower()
    return re.sub(r"[^a-z0-9]+", "", raw)


def candidate_jobs(emails: list["EmailIn"], jobs: list[Job]) -> list[Job]:
    """Tracked jobs whose company appears in any of these emails (sender, domain, subject, body),
    live applications first. Keeps the prompt short when the board holds hundreds of jobs."""
    hay = [_haystack(e) for e in emails]
    order = {s: i for i, s in enumerate(("interview", "screening", "acknowledged", "applied", "offer", "negotiating", "wishlist", "rejected"))}
    hits = []
    for job in jobs:
        key = company_key(job.company)
        if len(key) >= 3 and any(key in h for h in hay):
            hits.append(job)
    hits.sort(key=lambda j: (order.get(j.status, 9), -(j.updated_at or j.created_at or datetime.min.replace(tzinfo=timezone.utc)).timestamp()))
    return hits[:MAX_JOBS_IN_PROMPT]


# --------------------------------------------------------------------------- prompt + reply
@dataclass
class EmailIn:
    message_id: str
    thread_id: str
    from_name: str
    from_email: str
    subject: str
    received_at: datetime | None
    body: str = ""
    ref: str = ""


_MARKER_RE = re.compile(r"<<<\s*/?\s*(?:END\s+)?EMAIL[^>]*>>>", re.IGNORECASE)


def _defang(text: str) -> str:
    return _MARKER_RE.sub(" ", text or "")


def build_emails_block(emails: list[EmailIn]) -> str:
    parts = []
    for e in emails:
        when = e.received_at.strftime("%Y-%m-%d %H:%M UTC") if e.received_at else "unknown"
        parts.append(
            f"<<<EMAIL id={e.ref}>>>\nFrom: {_defang(e.from_name)} <{_defang(e.from_email)}>\n"
            f"Date: {when}\nSubject: {_defang(e.subject)}\n\n{_defang(e.body)}\n<<<END EMAIL>>>"
        )
    return "\n\n".join(parts)


def build_jobs_block(refs: dict[str, Job]) -> str:
    if not refs:
        return "(none of the tracked jobs match these senders)"
    return "\n".join(
        f"{ref} | {' '.join(j.company.split())[:80]} | {' '.join(j.title.split())[:120]} | {j.status}"
        for ref, j in refs.items()
    )


@dataclass
class Verdict:
    kind: str
    confidence: float
    job: Job | None
    company: str
    role: str
    summary: str
    interview_at: datetime | None
    job_url: str | None


def _clean(value, limit: int) -> str:
    return " ".join(value.split())[:limit] if isinstance(value, str) else ""


def _parse_when(value) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def parse_verdicts(content: str, email_refs: set[str], job_refs: dict[str, Job]) -> dict[str, Verdict]:
    """Validate the model's reply. Only ids from this batch survive; job ids must be ones we sent."""
    try:
        data = json.loads(content)
    except (json.JSONDecodeError, TypeError, ValueError):
        return {}
    items = data.get("emails") if isinstance(data, dict) else None
    if not isinstance(items, list):
        return {}
    out: dict[str, Verdict] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        ref = str(item.get("email_id", "")).strip()
        if ref not in email_refs or ref in out:
            continue
        kind = item.get("kind")
        if kind not in JOB_KINDS and kind != "other":
            continue
        try:
            confidence = max(0.0, min(1.0, float(item.get("confidence", 0))))
        except (TypeError, ValueError):
            confidence = 0.0
        job_ref = item.get("job_id")
        job = job_refs.get(str(job_ref).strip()) if isinstance(job_ref, str) else None
        url = item.get("job_url")
        url = url.strip()[:1000] if isinstance(url, str) and re.match(r"https?://", url.strip()) else None
        out[ref] = Verdict(
            kind=kind,
            confidence=confidence,
            job=job,
            company=_clean(item.get("company"), 200),
            role=_clean(item.get("role"), 300),
            summary=_clean(item.get("summary"), 400),
            interview_at=_parse_when(item.get("interview_at")) if kind == "interview" else None,
            job_url=url,
        )
    return out


# --------------------------------------------------------------------------- decisions
def decide(verdict: Verdict, threshold: float, email_at: datetime | None = None) -> tuple[str, str | None]:
    """(state, target status) for one email. Pure, so the rules are easy to test."""
    kind, job = verdict.kind, verdict.job
    if kind == "other":
        return SIGNAL_IGNORED, None
    if job is None:
        if kind == "new_job":
            return (SIGNAL_SUGGESTED, JobStatus.WISHLIST.value) if verdict.company else (SIGNAL_IGNORED, None)
        if kind == "applied_confirmation":
            return (SIGNAL_SUGGESTED, JobStatus.APPLIED.value) if verdict.company else (SIGNAL_IGNORED, None)
        # An update about a job we couldn't match: the user can pick the job or add it.
        return SIGNAL_REVIEW, KIND_STATUS[kind]
    if kind == "new_job":
        return SIGNAL_LOGGED, None
    if kind == "applied_confirmation":
        # Saying the application went in, while the card still sits in Saved: ask, never assume.
        if job.status == JobStatus.WISHLIST.value:
            return SIGNAL_REVIEW, JobStatus.APPLIED.value
        return SIGNAL_LOGGED, None
    target = KIND_STATUS[kind]
    if job.status == target:
        return SIGNAL_LOGGED, None
    if job_state.can_transition("gmail", job.status, target):
        return (SIGNAL_APPLIED if verdict.confidence >= threshold else SIGNAL_REVIEW), target
    if job.status == JobStatus.REJECTED.value and email_at and job.updated_at and email_at <= job.updated_at:
        return SIGNAL_LOGGED, None  # older than the card's closing: history, not news
    if job.status in (JobStatus.WISHLIST.value, JobStatus.REJECTED.value):
        return SIGNAL_REVIEW, target  # a person decides about saved/closed cards
    return SIGNAL_LOGGED, None  # already further along (e.g. an old screening email after the interview)


def gmail_link(mailbox: str | None, thread_id: str | None) -> str | None:
    if not thread_id:
        return None
    account = f"?authuser={mailbox}" if mailbox else ""
    return f"https://mail.google.com/mail/{account}#all/{thread_id}"


async def apply_verdict(
    db: AsyncSession, ws_id: uuid.UUID, mailbox: str, email: EmailIn, verdict: Verdict,
    signal: EmailSignal | None, threshold: float,
) -> str:
    state, target = decide(verdict, threshold, email.received_at)
    if signal is None:
        signal = EmailSignal(workspace_id=ws_id, source="gmail", message_id=email.message_id)
        db.add(signal)
    signal.thread_id = email.thread_id
    signal.mailbox = mailbox
    signal.received_at = email.received_at
    signal.kind = verdict.kind
    signal.confidence = round(verdict.confidence, 3)
    signal.state = state
    if state == SIGNAL_IGNORED:
        # Not about a job: keep only the id (so it isn't read again), nothing about its content.
        signal.from_name = signal.from_email = signal.subject = signal.summary = None
        signal.company = signal.role = signal.job_url = None
        signal.interview_at = signal.job_id = signal.to_status = None
        await db.flush()
        return state
    signal.from_name = email.from_name[:200]
    signal.from_email = email.from_email[:320]
    signal.subject = email.subject[:500]
    signal.summary = verdict.summary or None
    signal.company = verdict.company or (verdict.job.company if verdict.job else None)
    signal.role = verdict.role or (verdict.job.title if verdict.job else None)
    signal.job_url = verdict.job_url
    signal.interview_at = verdict.interview_at
    signal.job_id = verdict.job.id if verdict.job else None
    signal.to_status = target

    job = verdict.job
    if state == SIGNAL_APPLIED and job is not None and target:
        signal.prev_status = job.status
        await job_state.change_status(
            db, job, target, actor="gmail", confidence=verdict.confidence, ref_id=email.message_id,
            meta={
                "source": "gmail", "subject": signal.subject, "from": signal.from_email,
                "summary": signal.summary, "gmail_url": gmail_link(mailbox, email.thread_id),
            },
            now=email.received_at if email.received_at and email.received_at <= datetime.now(timezone.utc) else None,
        )
        # The database stamps updated_at, which leaves it unloaded here, and the emails still to come read it.
        await db.flush()
        await db.refresh(job, ["updated_at"])
    if job is not None and verdict.interview_at and state in (SIGNAL_APPLIED, SIGNAL_LOGGED):
        if job.status == JobStatus.INTERVIEW.value:
            job.interview_at = verdict.interview_at
    await db.flush()
    return state


# --------------------------------------------------------------------------- the run
@dataclass
class RunSummary:
    looked_at: int = 0
    job_emails: int = 0
    read_by_ai: int = 0
    applied: int = 0
    review: int = 0
    suggested: int = 0
    pending: int = 0
    stopped: str | None = None
    errors: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {k: v for k, v in self.__dict__.items() if k != "errors"} | {"errors": self.errors[:3]}


def _email_from_meta(msg: dict) -> EmailIn:
    name, addr = gmail_api.parse_from(gmail_api.header(msg, "From"))
    return EmailIn(
        message_id=str(msg["id"]),
        thread_id=str(msg.get("threadId") or ""),
        from_name=name,
        from_email=addr,
        subject=" ".join(gmail_api.header(msg, "Subject").split())[:500],
        received_at=gmail_api.received_at(msg),
    )


async def _parallel(fn, items: list) -> list:
    """`fn` over `items`, PARALLEL_READS at a time, results in order. The first error stops the rest."""
    slots = asyncio.Semaphore(PARALLEL_READS)

    async def one(item):
        async with slots:
            return await fn(item)

    tasks = [asyncio.create_task(one(i)) for i in items]
    try:
        return await asyncio.gather(*tasks)
    except BaseException:
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise


async def _new_message_ids(conn: GmailConnection, client: gmail_api.GmailClient) -> tuple[list[str], str | None]:
    """Message ids to look at this run, and the history cursor to store once they're handled
    (stored only at the end of a successful run, so a crash re-reads the same window)."""
    if not conn.backfill_done or not conn.history_id:
        profile = await client.profile()  # cursor first, so nothing arriving during the backfill is missed
        ids = await client.list_message_ids(backfill_query(settings.GMAIL_BACKFILL_DAYS), MAX_LIST)
        return ids, str(profile.get("historyId") or "") or conn.history_id
    try:
        ids, latest = await client.history_message_ids(conn.history_id, MAX_LIST)
        return ids, str(latest) if latest else conn.history_id
    except gmail_api.GmailApiError as e:
        if e.status != 404:
            raise
        profile = await client.profile()  # cursor too old: re-read the last few days instead
        ids = await client.list_message_ids(backfill_query(INCREMENTAL_FALLBACK_DAYS), MAX_LIST)
        return ids, str(profile.get("historyId") or "") or None


async def _log_failure(db: AsyncSession, ws_id: uuid.UUID, user_id: uuid.UUID, exc: Exception) -> None:
    db.add(AIFailureLog(
        workspace_id=ws_id, user_id=user_id, purpose="gmail_triage",
        error_kind=ai_service.classify_ai_error(exc), message=str(exc)[:300],
    ))
    await db.commit()


async def sync_connection(
    db: AsyncSession,
    conn: GmailConnection,
    *,
    client: gmail_api.GmailClient | None = None,
    role: str = "user",
) -> dict:
    """One sync of one mailbox. Commits as it goes; never raises for Gmail/AI trouble (the
    connection's status and last_error say what went wrong)."""
    summary = RunSummary()
    ws_id = conn.workspace_id
    conn_id = conn.id  # a rollback expires conn, so the handlers below must not read it from there
    own_client = client is None
    try:
        if client is None:
            refresh = gmail_api.decrypt_token(conn.refresh_token_enc)
            client = gmail_api.GmailClient(await gmail_api.refresh_access_token(refresh))
        ids, cursor = await _new_message_ids(conn, client)
        known = {
            mid: sig for mid, sig in (
                await db.execute(
                    select(EmailSignal.message_id, EmailSignal).where(
                        EmailSignal.workspace_id == ws_id, EmailSignal.source == "gmail",
                    )
                    .where(EmailSignal.message_id.in_(ids) | (EmailSignal.state == SIGNAL_PENDING))
                )
            ).all()
        }
        # Waiting from an earlier run first (oldest work), then today's new mail.
        pending_first = [m for m, s in known.items() if s.state == SIGNAL_PENDING]
        fresh = [m for m in ids if m not in known]
        summary.looked_at = len(fresh)

        async def read_meta(mid: str) -> dict | None:
            try:
                return await client.message_metadata(mid)
            except gmail_api.GmailApiError as e:
                if e.status == 404:  # deleted since
                    return None
                raise

        candidates: list[EmailIn] = []
        mids = pending_first + fresh
        for mid, meta in zip(mids, await _parallel(read_meta, mids)):
            if meta is None:
                continue
            if set(meta.get("labelIds", [])) & gmail_api.SKIP_LABELS:
                continue
            email = _email_from_meta(meta)
            if mid in known or looks_job_related(email.subject, str(meta.get("snippet", "")), gmail_api.header(meta, "From")):
                candidates.append(email)
        summary.job_emails = len(candidates)
        # Oldest first, so a later email wins (screening, then the rejection a week after).
        far_past = datetime.min.replace(tzinfo=timezone.utc)
        candidates.sort(key=lambda e: e.received_at or far_past)

        budget = max(0, settings.GMAIL_AI_MAX_PER_RUN)
        to_read, waiting = candidates[:budget], candidates[budget:]
        if to_read and not llm.any_provider_configured():
            summary.stopped = "no_ai"
            waiting, to_read = candidates, []

        jobs = list((await db.execute(select(Job).where(Job.workspace_id == ws_id))).scalars())
        threshold = settings.GMAIL_AUTO_CONFIDENCE
        batches = [to_read[i:i + BATCH_SIZE] for i in range(0, len(to_read), BATCH_SIZE)]

        async def read_body(email: EmailIn) -> None:
            email.body = gmail_api.message_text(await client.message_full(email.message_id), BODY_CHARS)

        async def triage(batch: list[EmailIn], job_refs: dict[str, Job]) -> dict:
            return await ai_service.call_ai(
                prompt_name="gmail_triage",
                vars={"jobs": build_jobs_block(job_refs), "emails": build_emails_block(batch)},
                purpose="gmail_triage",
            )

        for start in range(0, len(batches), PARALLEL_BATCHES):
            group = batches[start:start + PARALLEL_BATCHES]
            later = [e for batch in batches[start + PARALLEL_BATCHES:] for e in batch]
            try:
                await ai_service.check_ai_budget(db, str(ws_id), role)
            except ai_service.AIBudgetExceeded:
                summary.stopped = "budget"
                waiting = [e for batch in group for e in batch] + later + waiting
                break
            await _parallel(read_body, [e for batch in group for e in batch])
            refs: list[dict[str, Job]] = []
            for batch in group:
                for i, email in enumerate(batch, 1):
                    email.ref = f"E{i}"
                refs.append({f"J{i}": j for i, j in enumerate(candidate_jobs(batch, jobs), 1)})
            results = await asyncio.gather(*(triage(b, r) for b, r in zip(group, refs)), return_exceptions=True)
            failure: Exception | None = None
            for batch, job_refs, result in zip(group, refs, results):
                if isinstance(result, BaseException):
                    if not isinstance(result, Exception):
                        raise result
                    failure = failure or result
                    waiting = waiting + batch
                    continue
                await ai_service.log_ai_cost(
                    db, str(ws_id), str(conn.user_id), None,
                    result["model_name"], result["input_tokens"], result["output_tokens"], result["total_tokens"],
                    result["input_cost"], result["output_cost"], result["total_cost"], "gmail_triage",
                )
                if failure:
                    # An older batch failed: applying newer mail first could undo the order, so it waits too.
                    waiting = waiting + batch
                    continue
                verdicts = parse_verdicts(result["content"], {e.ref for e in batch}, job_refs)
                for email in batch:
                    verdict = verdicts.get(email.ref)
                    if verdict is None:
                        waiting.append(email)  # the model skipped it: try again next run
                        continue
                    state = await apply_verdict(db, ws_id, conn.google_email, email, verdict, known.get(email.message_id), threshold)
                    summary.read_by_ai += 1
                    if state == SIGNAL_APPLIED:
                        summary.applied += 1
                    elif state == SIGNAL_REVIEW:
                        summary.review += 1
                    elif state == SIGNAL_SUGGESTED:
                        summary.suggested += 1
            await db.commit()  # keep progress (and cost rows) even if a later group fails
            if failure:
                await _log_failure(db, ws_id, conn.user_id, failure)
                summary.stopped = "ai_error"
                waiting = waiting + later
                break

        for email in waiting:
            if email.message_id in known:
                continue
            db.add(EmailSignal(
                workspace_id=ws_id, source="gmail", message_id=email.message_id, thread_id=email.thread_id,
                mailbox=conn.google_email, received_at=email.received_at, state=SIGNAL_PENDING,
            ))
        summary.pending = len(waiting)

        conn.history_id = cursor
        conn.backfill_done = True
        conn.status = GMAIL_ACTIVE
        conn.last_error = None
    except gmail_api.GmailAuthError as e:
        await db.rollback()
        conn = await db.get(GmailConnection, conn_id) or conn
        conn.status = GMAIL_REVOKED
        conn.last_error = str(e)[:500]
        summary.errors.append("auth")
    except Exception as e:  # Gmail outage, network: try again next run
        logger.exception("gmail sync failed for connection %s", conn_id)
        await db.rollback()
        conn = await db.get(GmailConnection, conn_id) or conn
        conn.status = GMAIL_ERROR
        conn.last_error = f"{type(e).__name__}: {str(e)[:300]}"
        summary.errors.append(type(e).__name__)
    finally:
        if own_client and client is not None:
            await client.aclose()
    conn.last_sync_at = datetime.now(timezone.utc)
    conn.last_summary = summary.as_dict()
    await db.commit()
    return summary.as_dict()
