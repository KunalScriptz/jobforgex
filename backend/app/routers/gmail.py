"""Gmail connector: connect a mailbox (read-only), see what JobForge made of your job emails, and
confirm, dismiss, add or undo. Behind FEATURE_GMAIL (404 when off)."""
import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import RedirectResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import get_db
from app.dependencies.auth import get_current_user
from app.dependencies.workspace import current_workspace_id
from app.models.workspace import Workspace
from app.schemas.gmail import AddIn, AddOut, ConfirmIn, EmailSignalOut, GmailStatus
from app.models.gmail import SIGNAL_APPLIED, SIGNAL_REVIEW, SIGNAL_SUGGESTED, SIGNAL_UNDONE
from app.services import gmail_api, gmail_inbox, ratelimit
from app.services.gmail_inbox import SignalError
from app.services.ingest import NoBoardError

logger = logging.getLogger(__name__)

SYNC_NOW_LIMIT = 6  # per workspace per hour
SYNC_NOW_WINDOW_S = 3600
LISTS = {
    "review": (SIGNAL_REVIEW,),
    "suggested": (SIGNAL_SUGGESTED,),
    "updates": (SIGNAL_APPLIED, SIGNAL_UNDONE),
}


async def require_gmail_enabled() -> None:
    if not settings.FEATURE_GMAIL:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Gmail is not enabled")


router = APIRouter(prefix="/api/v1/gmail", tags=["gmail"], dependencies=[Depends(require_gmail_enabled)])


def _queue_sync(connection_id: uuid.UUID) -> None:
    from app.tasks.gmail import sync_gmail_connection

    sync_gmail_connection.delay(str(connection_id))


def _back_to_app(**params: str) -> RedirectResponse:
    query = "&".join(f"{k}={v}" for k, v in params.items())
    return RedirectResponse(url=f"{settings.FRONTEND_URL}/gmail?{query}")


# --------------------------------------------------------------------------- connect
@router.get("/status", response_model=GmailStatus)
async def get_status(ws_id: uuid.UUID = Depends(current_workspace_id), db: AsyncSession = Depends(get_db)):
    return await gmail_inbox.status(db, ws_id)


@router.post("/connect")
async def connect(
    user: dict = Depends(get_current_user),
    ws_id: uuid.UUID = Depends(current_workspace_id),
):
    """The Google consent URL. The browser goes there itself (the app's token can't ride along a
    redirect), and Google sends it back to /callback with our signed state."""
    if not gmail_api.configured():
        raise HTTPException(status_code=status.HTTP_501_NOT_IMPLEMENTED, detail="Google sign-in is not configured")
    state = gmail_api.make_state(user["user_id"], str(ws_id))
    return {"url": gmail_api.consent_url(state, login_hint=user.get("email"))}


@router.get("/callback")
async def callback(
    state: str = Query(...),
    code: str | None = Query(None),
    error: str | None = Query(None),
    db: AsyncSession = Depends(get_db),
):
    """Public on purpose (Google's redirect carries no app token): the signed, expiring state is
    the credential, and it must name a workspace its user owns."""
    owner = gmail_api.read_state(state)
    if owner is None:
        return _back_to_app(error="expired")
    if error or not code:
        return _back_to_app(error="denied")
    user_id, ws_id = owner
    ws = await db.get(Workspace, uuid.UUID(ws_id))
    if ws is None or str(ws.owner_user_id) != user_id:
        return _back_to_app(error="expired")
    try:
        tokens = await gmail_api.exchange_code(code)
    except gmail_api.GmailAuthError:
        return _back_to_app(error="exchange")
    if gmail_api.GMAIL_SCOPE not in str(tokens.get("scope", "")).split():
        return _back_to_app(error="scope")  # the user unticked "Read your email"
    refresh = tokens.get("refresh_token")
    if not refresh:
        return _back_to_app(error="exchange")
    client = gmail_api.GmailClient(tokens["access_token"])
    try:
        profile = await client.profile()
    except (gmail_api.GmailApiError, gmail_api.GmailAuthError):
        return _back_to_app(error="exchange")
    finally:
        await client.aclose()
    conn = await gmail_inbox.save_connection(db, ws.id, uuid.UUID(user_id), str(profile.get("emailAddress", "")), refresh)
    await db.commit()
    try:
        _queue_sync(conn.id)
    except Exception:  # broker down: the scheduled sync picks it up
        logger.exception("could not queue the first Gmail sync")
    return _back_to_app(connected="1")


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
async def disconnect(ws_id: uuid.UUID = Depends(current_workspace_id), db: AsyncSession = Depends(get_db)):
    await gmail_inbox.disconnect(db, ws_id)


@router.post("/sync", status_code=status.HTTP_202_ACCEPTED)
async def sync_now(ws_id: uuid.UUID = Depends(current_workspace_id), db: AsyncSession = Depends(get_db)):
    conn = await gmail_inbox.get_connection(db, ws_id)
    if conn is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Connect Gmail first")
    if not await ratelimit.allow(f"gmail-sync:{ws_id}", SYNC_NOW_LIMIT, SYNC_NOW_WINDOW_S):
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail="Synced a lot already: try again later")
    _queue_sync(conn.id)
    return {"queued": True}


# --------------------------------------------------------------------------- emails
@router.get("/signals", response_model=list[EmailSignalOut])
async def list_signals(
    list_name: str = Query("review", alias="list"),
    limit: int = Query(100, ge=1, le=300),
    ws_id: uuid.UUID = Depends(current_workspace_id),
    db: AsyncSession = Depends(get_db),
):
    states = LISTS.get(list_name)
    if states is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Unknown list '{list_name}'")
    return await gmail_inbox.list_signals(db, ws_id, states, limit)


@router.get("/jobs/{job_id}/emails", response_model=list[EmailSignalOut])
async def job_emails(job_id: uuid.UUID, ws_id: uuid.UUID = Depends(current_workspace_id), db: AsyncSession = Depends(get_db)):
    return await gmail_inbox.job_emails(db, ws_id, job_id)


def _not_found() -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Email not found")


@router.post("/signals/{signal_id}/confirm", response_model=EmailSignalOut)
async def confirm(
    signal_id: uuid.UUID, data: ConfirmIn,
    ws_id: uuid.UUID = Depends(current_workspace_id), db: AsyncSession = Depends(get_db),
):
    try:
        sig = await gmail_inbox.confirm(db, ws_id, signal_id, job_id=data.job_id, to_status=data.to_status)
    except SignalError as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e))
    if sig is None:
        raise _not_found()
    return gmail_inbox.signal_out(sig)


@router.post("/signals/{signal_id}/dismiss", response_model=EmailSignalOut)
async def dismiss(signal_id: uuid.UUID, ws_id: uuid.UUID = Depends(current_workspace_id), db: AsyncSession = Depends(get_db)):
    try:
        sig = await gmail_inbox.dismiss(db, ws_id, signal_id)
    except SignalError as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e))
    if sig is None:
        raise _not_found()
    return gmail_inbox.signal_out(sig)


@router.post("/signals/{signal_id}/add", response_model=AddOut)
async def add(
    signal_id: uuid.UUID, data: AddIn,
    ws_id: uuid.UUID = Depends(current_workspace_id), db: AsyncSession = Depends(get_db),
):
    try:
        result = await gmail_inbox.add_to_board(
            db, ws_id, signal_id, to_status=data.to_status, company=data.company, title=data.title
        )
    except SignalError as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e))
    except NoBoardError:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Create a board before adding jobs")
    if result is None:
        raise _not_found()
    sig, job_id, duplicate = result
    return {"signal": gmail_inbox.signal_out(sig), "job_id": job_id, "duplicate": duplicate}


@router.post("/signals/{signal_id}/undo", response_model=EmailSignalOut)
async def undo(signal_id: uuid.UUID, ws_id: uuid.UUID = Depends(current_workspace_id), db: AsyncSession = Depends(get_db)):
    try:
        sig = await gmail_inbox.undo(db, ws_id, signal_id)
    except SignalError as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e))
    if sig is None:
        raise _not_found()
    return gmail_inbox.signal_out(sig)
