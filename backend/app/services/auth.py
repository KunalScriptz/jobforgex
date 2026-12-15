import bcrypt
import uuid
import hashlib
import httpx
from datetime import datetime, timedelta, timezone
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from jose import jwt, JWTError

from app.config import settings
from app.models.user import User, RefreshToken, VerificationToken, PasswordResetToken
from app.models.user_role import UserRole
from app.models.workspace import Workspace
from app.models.subscription import Subscription
from app.services.instance_settings import check_signup_allowed


def normalize_email(email: str) -> str:
    return (email or "").strip().lower()


async def get_user_by_email(db: AsyncSession, email: str) -> User | None:
    """Case-insensitive lookup, so `Foo@Gmail.com` (password) and `foo@gmail.com` (Google) are
    the same account. Emails are stored lowercase from now on; older rows may not be."""
    result = await db.execute(select(User).where(func.lower(User.email) == normalize_email(email)).limit(1))
    return result.scalar_one_or_none()


async def revoke_all_sessions(db: AsyncSession, user_id: uuid.UUID) -> None:
    await db.execute(delete(RefreshToken).where(RefreshToken.user_id == user_id))


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def verify_password(password: str, hashed: str) -> bool:
    return bcrypt.checkpw(password.encode(), hashed.encode())


def create_access_token(user_id: str, email: str, role: str, workspace_id: str | None = None) -> str:
    expire = datetime.now(timezone.utc) + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    claims = {
        "sub": user_id,
        "email": email,
        "role": role,
        "exp": expire,
    }
    if workspace_id:
        claims["workspace_id"] = workspace_id
    return jwt.encode(claims, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)


def create_refresh_token() -> tuple[str, str, datetime]:
    token = str(uuid.uuid4())
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    expires_at = datetime.now(timezone.utc) + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS)
    return token, token_hash, expires_at


def decode_access_token(token: str) -> dict:
    return jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])


async def resolve_role(db: AsyncSession, user: User) -> str:
    """The user's role, with ADMIN_EMAILS as the single source of truth for "admin".

    A verified email listed in ADMIN_EMAILS is an admin; anyone else is a plain user, so removing
    an address from the env demotes it at that person's next login/refresh. `email_verified` is
    required so nobody can claim an admin address through the password /register path.
    """
    is_admin = bool(user.email_verified) and user.email.strip().lower() in settings.admin_emails
    wanted = "admin" if is_admin else "user"
    result = await db.execute(select(UserRole).where(UserRole.user_id == user.id))
    row = result.scalar_one_or_none()
    if row is None:
        db.add(UserRole(user_id=user.id, role=wanted))
        await db.flush()
    elif row.role != wanted:
        row.role = wanted
        await db.flush()
    return wanted


# --- Digest unsubscribe links -------------------------------------------------------------
# Signed with a key DERIVED from JWT_SECRET, never JWT_SECRET itself. An unsubscribe link sits in
# an inbox for a year (and gets forwarded/archived), so if it shared the access-token key a leaked
# link would also be a valid API login. A different key makes the two token kinds unusable for
# each other: decode_access_token() rejects these, and the decoder below rejects access tokens.
_DIGEST_UNSUB_PURPOSE = "digest_unsub"
DIGEST_UNSUB_TTL = timedelta(days=365)


def _digest_unsub_key() -> str:
    return hashlib.sha256(f"digest-unsub|{settings.JWT_SECRET}".encode()).hexdigest()


def create_digest_unsubscribe_token(user_id: str) -> str:
    claims = {
        "sub": str(user_id),
        "purpose": _DIGEST_UNSUB_PURPOSE,
        "exp": datetime.now(timezone.utc) + DIGEST_UNSUB_TTL,
    }
    return jwt.encode(claims, _digest_unsub_key(), algorithm="HS256")


def decode_digest_unsubscribe_token(token: str) -> str | None:
    """The user id the token was issued for, or None if it is invalid, expired or the wrong kind."""
    try:
        claims = jwt.decode(token, _digest_unsub_key(), algorithms=["HS256"])
    except JWTError:
        return None
    if claims.get("purpose") != _DIGEST_UNSUB_PURPOSE:
        return None
    sub = str(claims.get("sub") or "")
    try:
        uuid.UUID(sub)
    except ValueError:
        return None
    return sub


class AccountExistsError(ValueError):
    pass


async def register_user(db: AsyncSession, email: str, password: str, full_name: str | None = None) -> dict:
    email = normalize_email(email)
    existing = await get_user_by_email(db, email)
    if existing:
        # Never attach a password to an existing account here: that would let anyone who knows
        # an address take over its (Google) account. Owning the inbox is proven via the reset link.
        if existing.google_id and not existing.password_hash:
            raise AccountExistsError(
                "This email already has an account (signed up with Google). Sign in with Google, "
                "or use 'Forgot password' to set a password for it."
            )
        raise AccountExistsError("An account with this email already exists. Sign in instead.")
    await check_signup_allowed(db, email)

    user = User(
        email=email,
        password_hash=hash_password(password),
        full_name=(full_name or "").strip() or None,
    )
    db.add(user)
    await db.flush()

    user_role = UserRole(user_id=user.id, role="user")
    db.add(user_role)

    subscription = Subscription(
        user_id=user.id,
        plan="free",
        plan_id="free",
        subscription_status="active",
    )
    db.add(subscription)

    await db.flush()
    return {
        "id": str(user.id),
        "email": user.email,
        "full_name": user.full_name,
        "role": "user",
    }


async def login_user(db: AsyncSession, email: str, password: str) -> dict:
    user = await get_user_by_email(db, email)
    if not user:
        raise ValueError("Invalid email or password")
    if not user.password_hash:
        raise ValueError("This account was created with Google Sign-In. Please sign in with Google, or use 'Forgot password' to set a password.")
    try:
        ok = verify_password(password, user.password_hash)
    except ValueError:  # a malformed hash (e.g. a placeholder) is a failed login, not a 500
        ok = False
    if not ok:
        raise ValueError("Invalid email or password")

    role = await resolve_role(db, user)
    user.last_login_at = datetime.now(timezone.utc)

    ws_result = await db.execute(select(Workspace).where(Workspace.owner_user_id == user.id).limit(1))
    workspace = ws_result.scalar_one_or_none()
    workspace_id = str(workspace.id) if workspace else None
    workspace_name = workspace.name if workspace else None

    access_token = create_access_token(
        user_id=str(user.id),
        email=user.email,
        role=role,
        workspace_id=workspace_id,
    )

    raw_token, token_hash, expires_at = create_refresh_token()
    rt = RefreshToken(user_id=user.id, token_hash=token_hash, expires_at=expires_at)
    db.add(rt)
    await db.flush()

    return {
        "access_token": access_token,
        "refresh_token": raw_token,
        "token_type": "bearer",
        "user": {
            "id": user.id,
            "email": user.email,
            "full_name": user.full_name,
            "email_verified": user.email_verified,
            "role": role,
            "workspace_id": workspace_id,
            "workspace_name": workspace_name,
            "created_at": user.created_at,
        },
    }


class PasswordChangeError(ValueError):
    pass


async def set_password(
    db: AsyncSession, user_id: uuid.UUID, new_password: str, current_password: str | None
) -> dict:
    """Set (first time) or change the password of a signed-in user, then sign out every session and
    return fresh tokens for this one.

    Changing an existing password needs the current one. Setting the first one (a Google-only
    account) needs only the signed-in session, and only on a verified email, so the password can
    never be attached to an address nobody proved they own.
    """
    user = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if not user:
        raise PasswordChangeError("User not found")
    if user.password_hash:
        try:
            ok = bool(current_password) and verify_password(current_password, user.password_hash)
        except ValueError:
            ok = False
        if not ok:
            raise PasswordChangeError("Your current password is incorrect.")
    elif not user.email_verified:
        raise PasswordChangeError("Verify your email first, or use 'Forgot password' on the sign-in page.")

    user.password_hash = hash_password(new_password)
    await revoke_all_sessions(db, user.id)
    await db.flush()
    return await login_user(db, user.email, new_password)


async def refresh_access_token(db: AsyncSession, refresh_token: str) -> dict:
    token_hash = hashlib.sha256(refresh_token.encode()).hexdigest()
    result = await db.execute(
        select(RefreshToken).where(
            RefreshToken.token_hash == token_hash,
            RefreshToken.expires_at > datetime.now(timezone.utc),
        )
    )
    rt = result.scalar_one_or_none()
    if not rt:
        raise ValueError("Invalid or expired refresh token")

    await db.delete(rt)

    user_result = await db.execute(select(User).where(User.id == rt.user_id))
    user = user_result.scalar_one_or_none()
    if not user:
        raise ValueError("User not found")

    role = await resolve_role(db, user)
    user.last_login_at = datetime.now(timezone.utc)

    ws_result = await db.execute(select(Workspace).where(Workspace.owner_user_id == user.id).limit(1))
    workspace = ws_result.scalar_one_or_none()

    access_token = create_access_token(
        user_id=str(user.id),
        email=user.email,
        role=role,
        workspace_id=str(workspace.id) if workspace else None,
    )

    new_raw, new_hash, expires_at = create_refresh_token()
    new_rt = RefreshToken(user_id=user.id, token_hash=new_hash, expires_at=expires_at)
    db.add(new_rt)
    await db.flush()

    return {"access_token": access_token, "refresh_token": new_raw, "token_type": "bearer"}


async def revoke_refresh_token(db: AsyncSession, refresh_token: str) -> None:
    token_hash = hashlib.sha256(refresh_token.encode()).hexdigest()
    result = await db.execute(select(RefreshToken).where(RefreshToken.token_hash == token_hash))
    rt = result.scalar_one_or_none()
    if rt:
        await db.delete(rt)
        await db.flush()


async def create_email_verification_token(db: AsyncSession, user_id: uuid.UUID) -> str:
    token = str(uuid.uuid4())
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    expires_at = datetime.now(timezone.utc) + timedelta(hours=24)

    vt = VerificationToken(user_id=user_id, token_hash=token_hash, expires_at=expires_at)
    db.add(vt)
    await db.flush()
    return token


async def verify_email(db: AsyncSession, token: str) -> bool:
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    result = await db.execute(
        select(VerificationToken)
        .where(VerificationToken.token_hash == token_hash)
        .where(VerificationToken.used == False)
        .where(VerificationToken.expires_at > datetime.now(timezone.utc))
    )
    vt = result.scalar_one_or_none()
    if not vt:
        return False

    vt.used = True
    user_result = await db.execute(select(User).where(User.id == vt.user_id))
    user = user_result.scalar_one_or_none()
    if user:
        user.email_verified = True
        user.verified_at = datetime.now(timezone.utc)
    await db.flush()
    return True


async def create_password_reset_token(db: AsyncSession, email: str) -> str | None:
    user = await get_user_by_email(db, email)
    if not user:
        return None

    token = str(uuid.uuid4())
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    expires_at = datetime.now(timezone.utc) + timedelta(hours=1)

    prt = PasswordResetToken(user_id=user.id, token_hash=token_hash, expires_at=expires_at)
    db.add(prt)
    await db.flush()
    return token


async def reset_password(db: AsyncSession, token: str, new_password: str) -> bool:
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    result = await db.execute(
        select(PasswordResetToken)
        .where(PasswordResetToken.token_hash == token_hash)
        .where(PasswordResetToken.used == False)
        .where(PasswordResetToken.expires_at > datetime.now(timezone.utc))
    )
    prt = result.scalar_one_or_none()
    if not prt:
        return False

    prt.used = True
    user_result = await db.execute(select(User).where(User.id == prt.user_id))
    user = user_result.scalar_one_or_none()
    if user:
        user.password_hash = hash_password(new_password)
        # Following the emailed link proves the person owns the inbox.
        if not user.email_verified:
            user.email_verified = True
            user.verified_at = datetime.now(timezone.utc)
        # Sign out every existing session and kill any other outstanding reset links.
        await revoke_all_sessions(db, user.id)
        await db.execute(
            update(PasswordResetToken)
            .where(PasswordResetToken.user_id == user.id, PasswordResetToken.used == False)  # noqa: E712
            .values(used=True)
        )
    await db.flush()
    return True


async def google_auth_user(db: AsyncSession, code: str) -> dict:
    client_id = settings.GOOGLE_CLIENT_ID
    client_secret = settings.GOOGLE_CLIENT_SECRET
    redirect_uri = settings.GOOGLE_REDIRECT_URI
    if not client_id or not client_secret:
        raise ValueError("Google OAuth is not configured")

    async with httpx.AsyncClient(timeout=30) as http:
        token_resp = await http.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": client_id,
                "client_secret": client_secret,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        if token_resp.status_code != 200:
            raise ValueError(f"Google token exchange failed: {token_resp.text[:300]}")
        token_data = token_resp.json()
        access_token = token_data.get("access_token")
        if not access_token:
            raise ValueError("No access token from Google")

        user_resp = await http.get(
            "https://www.googleapis.com/oauth2/v3/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if user_resp.status_code != 200:
            raise ValueError(f"Google userinfo failed: {user_resp.text[:300]}")
        user_info = user_resp.json()
        google_id = user_info.get("sub")
        email = user_info.get("email")
        name = user_info.get("name")
        picture = user_info.get("picture")
        email_verified = user_info.get("email_verified", False)

        if not google_id or not email:
            raise ValueError("Google did not provide required user info")

    result = await db.execute(select(User).where(User.google_id == google_id))
    user = result.scalar_one_or_none()
    is_new = False

    if not user:
        user = await get_user_by_email(db, email)
        if user and not email_verified:
            raise ValueError("Google has not verified this email address, so it can't be linked to the existing account.")
        if user:
            # Linking Google to an existing email/password account: same user row, so all data
            # stays. If that password account never verified its email, the password may have
            # been set by someone who doesn't own the inbox (account pre-hijacking), so drop it
            # and its sessions; the real owner can set a new one with 'Forgot password'.
            if not user.email_verified and user.password_hash:
                user.password_hash = ""
                await revoke_all_sessions(db, user.id)
            user.google_id = google_id
            user.avatar_url = picture
            if not user.full_name and name:
                user.full_name = name
            if email_verified and not user.email_verified:
                user.email_verified = True
                user.verified_at = datetime.now(timezone.utc)
            await db.flush()
        else:
            await check_signup_allowed(db, email)
            user = User(
                email=normalize_email(email),
                password_hash="",
                full_name=name,
                google_id=google_id,
                avatar_url=picture,
                email_verified=email_verified,
                verified_at=datetime.now(timezone.utc) if email_verified else None,
            )
            db.add(user)
            await db.flush()

            user_role = UserRole(user_id=user.id, role="user")
            db.add(user_role)

            subscription = Subscription(
                user_id=user.id,
                plan="free",
                plan_id="free",
                subscription_status="active",
            )
            db.add(subscription)
            await db.flush()
            is_new = True

    role = await resolve_role(db, user)
    user.last_login_at = datetime.now(timezone.utc)

    ws_result = await db.execute(select(Workspace).where(Workspace.owner_user_id == user.id).limit(1))
    workspace = ws_result.scalar_one_or_none()
    workspace_id = str(workspace.id) if workspace else None

    access_token_jwt = create_access_token(
        user_id=str(user.id),
        email=user.email,
        role=role,
        workspace_id=workspace_id,
    )

    raw_token, token_hash, expires_at = create_refresh_token()
    rt = RefreshToken(user_id=user.id, token_hash=token_hash, expires_at=expires_at)
    db.add(rt)
    await db.flush()

    return {
        "access_token": access_token_jwt,
        "refresh_token": raw_token,
        "token_type": "bearer",
        "is_new": is_new,
        "user": {
            "id": str(user.id),
            "email": user.email,
            "full_name": user.full_name,
            "email_verified": user.email_verified,
            "role": role,
            "workspace_id": workspace_id,
            "workspace_name": workspace.name if workspace else None,
            "created_at": user.created_at,
        },
    }
