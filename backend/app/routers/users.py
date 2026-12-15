import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.dependencies.auth import get_current_user
from app.schemas.user import UserProfileOut, UserProfileUpdate
from app.services import auth as auth_service
from app.services import ratelimit
from app.services import user as user_service
from app.services.auth import decode_digest_unsubscribe_token
from app.services.email import send_email_background

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/users", tags=["users"])


def _to_out(user, is_admin: bool = False) -> UserProfileOut:
    return UserProfileOut(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        current_salary=user.current_salary,
        salary_currency=user.salary_currency,
        salary_frequency=user.salary_frequency,
        location=user.location,
        avatar_preset=user.avatar_preset,
        phone=user.phone,
        linkedin_url=user.linkedin_url,
        portfolio_url=user.portfolio_url,
        current_title=user.current_title,
        current_company=user.current_company,
        digest_enabled=user.digest_enabled,
        profile_complete=bool(user.location),
        is_admin=is_admin,
        has_password=bool(user.password_hash),
        google_linked=bool(user.google_id),
    )


@router.get("/me", response_model=UserProfileOut)
async def get_me(
    user: dict = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    profile = await user_service.get_profile(db, uuid.UUID(user["user_id"]))
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    return _to_out(profile, is_admin=user.get("role") == "admin")


@router.patch("/me", response_model=UserProfileOut)
async def update_me(
    data: UserProfileUpdate,
    user: dict = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    fields = data.model_dump(exclude_unset=True)
    profile = await user_service.update_profile(db, uuid.UUID(user["user_id"]), **fields)
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    return _to_out(profile, is_admin=user.get("role") == "admin")


class PasswordSet(BaseModel):
    new_password: str = Field(min_length=8, max_length=128)
    current_password: str | None = Field(default=None, max_length=128)


@router.put("/me/password")
async def set_my_password(
    data: PasswordSet,
    user: dict = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Set a password on a Google account (or change an existing one). Signs out other sessions and
    returns new tokens for this one."""
    if not await ratelimit.allow(f"set-password:{user['user_id']}", 5, 900):
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Too many attempts. Try again in a few minutes.")
    try:
        result = await auth_service.set_password(
            db, uuid.UUID(user["user_id"]), data.new_password, data.current_password
        )
    except auth_service.PasswordChangeError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    send_email_background(result["user"]["email"], "password_changed", frontend_url=settings.FRONTEND_URL)
    return {"ok": True, "access_token": result["access_token"], "refresh_token": result["refresh_token"]}


class DigestUnsubscribe(BaseModel):
    token: str = Field(min_length=1, max_length=2000)


@router.post("/digest/unsubscribe")
async def unsubscribe_digest(
    data: DigestUnsubscribe,
    db: AsyncSession = Depends(get_db),
):
    """Public, one-click unsubscribe from the link in the digest email.

    The signed token *is* the authentication (it only authorises this one action, and is signed
    with a key that cannot be used as a login). Idempotent, and it answers the same whether or
    not the user still exists, so it can't be used to probe for accounts.
    """
    user_id = decode_digest_unsubscribe_token(data.token)
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This unsubscribe link is invalid or has expired. You can turn the digest off in Settings.",
        )
    await user_service.update_profile(db, uuid.UUID(user_id), digest_enabled=False)
    return {"ok": True}


@router.post("/me/digest/test", status_code=status.HTTP_202_ACCEPTED)
async def send_test_digest(user: dict = Depends(get_current_user)):
    """Queue a digest to the caller only. Goes through the real path (Redis, worker, SMTP), so
    it doubles as an end-to-end check that digest email delivery works."""
    if not await ratelimit.allow(f"digest-test:{user['user_id']}", limit=3, window_s=3600):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many test digests. Try again in an hour.",
        )

    from app.tasks.digest import send_digest_for_user

    try:
        send_digest_for_user.delay(user["user_id"])
    except Exception:  # broker unreachable, etc.
        logger.exception("could not queue test digest")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Could not queue the test digest right now. Please try again shortly.",
        )
    return {"queued": True}
