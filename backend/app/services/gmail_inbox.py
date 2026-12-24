"""The API side of the Gmail connector: connection status, the review / suggestion lists, and the
user's actions on them. Every query is scoped to the caller's workspace."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.gmail import (
    SIGNAL_ADDED, SIGNAL_APPLIED, SIGNAL_DISMISSED, SIGNAL_LOGGED, SIGNAL_PENDING, SIGNAL_REVIEW,
    SIGNAL_SUGGESTED, SIGNAL_UNDONE, EmailSignal, GmailConnection,
)
from app.models.job import Job, JobStatus
from app.services import gmail_api, job_state
from app.services.gmail_sync import gmail_link
from app.services.ingest import ingest_job

ADDABLE_STATUSES = {s.value for s in JobStatus} - {JobStatus.NEGOTIATING.value}


class SignalError(ValueError):
    """An action that doesn't fit the email's current state (shown to the user as a 409/400)."""


async def get_connection(db: AsyncSession, ws_id: uuid.UUID) -> GmailConnection | None:
    return (await db.execute(select(GmailConnection).where(GmailConnection.workspace_id == ws_id))).scalar_one_or_none()


async def save_connection(
    db: AsyncSession, ws_id: uuid.UUID, user_id: uuid.UUID, google_email: str, refresh_token: str
) -> GmailConnection:
    """Create the workspace's connection, or replace it (reconnecting, or a different mailbox)."""
    conn = await get_connection(db, ws_id)
    if conn is not None and conn.google_email.lower() != google_email.lower():
        # A different mailbox: its cursor and backfill state mean nothing for the new one.
        await db.execute(delete(EmailSignal).where(EmailSignal.workspace_id == ws_id, EmailSignal.state == SIGNAL_PENDING))
        conn.history_id = None
        conn.backfill_done = False
    if conn is None:
        conn = GmailConnection(workspace_id=ws_id, user_id=user_id, google_email=google_email, refresh_token_enc="")
        db.add(conn)
    conn.user_id = user_id
    conn.google_email = google_email
    conn.refresh_token_enc = gmail_api.encrypt_token(refresh_token)
    conn.status = "active"
    conn.last_error = None
    await db.flush()
    return conn


async def disconnect(db: AsyncSession, ws_id: uuid.UUID) -> bool:
    """Revoke Google's grant and forget the mailbox. Emails waiting for review or still unread go
    too; emails already linked to jobs stay on those jobs' timelines."""
    conn = await get_connection(db, ws_id)
    if conn is None:
        return False
    try:
        await gmail_api.revoke(gmail_api.decrypt_token(conn.refresh_token_enc))
    except gmail_api.GmailAuthError:
        pass
    await db.execute(
        delete(EmailSignal).where(
            EmailSignal.workspace_id == ws_id,
            EmailSignal.state.in_((SIGNAL_PENDING, SIGNAL_REVIEW, SIGNAL_SUGGESTED)),
        )
    )
    await db.delete(conn)
    await db.flush()
    return True


async def status(db: AsyncSession, ws_id: uuid.UUID) -> dict:
    conn = await get_connection(db, ws_id)
    counts = dict(
        (
            await db.execute(
                select(EmailSignal.state, func.count())
                .where(EmailSignal.workspace_id == ws_id, EmailSignal.state.in_((SIGNAL_REVIEW, SIGNAL_SUGGESTED, SIGNAL_PENDING)))
                .group_by(EmailSignal.state)
            )
        ).all()
    )
    week_ago = datetime.now(timezone.utc) - timedelta(days=7)
    applied_7d = (
        await db.execute(
            select(func.count()).select_from(EmailSignal).where(
                EmailSignal.workspace_id == ws_id, EmailSignal.state == SIGNAL_APPLIED, EmailSignal.updated_at >= week_ago
            )
        )
    ).scalar_one()
    return {
        "configured": gmail_api.configured(),
        "connected": conn is not None,
        "google_email": conn.google_email if conn else None,
        "status": conn.status if conn else None,
        "backfill_done": conn.backfill_done if conn else False,
        "last_sync_at": conn.last_sync_at if conn else None,
        "last_error": conn.last_error if conn else None,
        "last_summary": conn.last_summary if conn else None,
        "review": int(counts.get(SIGNAL_REVIEW, 0)),
        "suggested": int(counts.get(SIGNAL_SUGGESTED, 0)),
        "pending": int(counts.get(SIGNAL_PENDING, 0)),
        "updated_7d": int(applied_7d),
    }


def signal_out(sig: EmailSignal, job: Job | None = None) -> dict:
    return {
        "id": sig.id,
        "state": sig.state,
        "kind": sig.kind,
        "confidence": float(sig.confidence) if sig.confidence is not None else None,
        "from_name": sig.from_name,
        "from_email": sig.from_email,
        "subject": sig.subject,
        "summary": sig.summary,
        "company": sig.company,
        "role": sig.role,
        "job_url": sig.job_url,
        "received_at": sig.received_at,
        "interview_at": sig.interview_at,
        "to_status": sig.to_status,
        "prev_status": sig.prev_status,
        "job_id": sig.job_id,
        "job_company": job.company if job else None,
        "job_title": job.title if job else None,
        "job_status": job.status if job else None,
        "gmail_url": gmail_link(sig.mailbox, sig.thread_id),
    }


async def list_signals(db: AsyncSession, ws_id: uuid.UUID, states: tuple[str, ...], limit: int) -> list[dict]:
    rows = (
        await db.execute(
            select(EmailSignal, Job)
            .outerjoin(Job, (Job.id == EmailSignal.job_id) & (Job.workspace_id == ws_id))
            .where(EmailSignal.workspace_id == ws_id, EmailSignal.state.in_(states))
            .order_by(EmailSignal.received_at.desc().nulls_last())
            .limit(limit)
        )
    ).all()
    return [signal_out(sig, job) for sig, job in rows]


async def job_emails(db: AsyncSession, ws_id: uuid.UUID, job_id: uuid.UUID) -> list[dict]:
    rows = (
        await db.execute(
            select(EmailSignal).where(
                EmailSignal.workspace_id == ws_id, EmailSignal.job_id == job_id,
                EmailSignal.state.in_((SIGNAL_APPLIED, SIGNAL_LOGGED, SIGNAL_REVIEW, SIGNAL_ADDED, SIGNAL_UNDONE, SIGNAL_DISMISSED)),
            ).order_by(EmailSignal.received_at.desc().nulls_last()).limit(50)
        )
    ).scalars()
    return [signal_out(s) for s in rows]


async def _signal(db: AsyncSession, ws_id: uuid.UUID, signal_id: uuid.UUID) -> EmailSignal | None:
    return (
        await db.execute(select(EmailSignal).where(EmailSignal.id == signal_id, EmailSignal.workspace_id == ws_id))
    ).scalar_one_or_none()


async def _job(db: AsyncSession, ws_id: uuid.UUID, job_id: uuid.UUID) -> Job | None:
    return (await db.execute(select(Job).where(Job.id == job_id, Job.workspace_id == ws_id))).scalar_one_or_none()


def _evidence(sig: EmailSignal) -> dict:
    return {
        "source": "gmail", "subject": sig.subject, "from": sig.from_email, "summary": sig.summary,
        "gmail_url": gmail_link(sig.mailbox, sig.thread_id),
    }


async def confirm(
    db: AsyncSession, ws_id: uuid.UUID, signal_id: uuid.UUID, *, job_id: uuid.UUID | None, to_status: str | None
) -> EmailSignal | None:
    """The user confirms a review item: move its job (or the job they picked) to the status."""
    sig = await _signal(db, ws_id, signal_id)
    if sig is None:
        return None
    if sig.state != SIGNAL_REVIEW:
        raise SignalError("This email was already handled")
    target = to_status or sig.to_status
    if target not in ADDABLE_STATUSES:
        raise SignalError("Pick a status")
    job = await _job(db, ws_id, job_id or sig.job_id) if (job_id or sig.job_id) else None
    if job is None:
        raise SignalError("Pick the job this email is about")
    sig.prev_status = job.status
    sig.job_id = job.id
    sig.to_status = target
    if job.status != target:
        # A person decided, so the user rules apply (any move, including reopening a closed card).
        await job_state.change_status(db, job, target, actor="user", ref_id=sig.message_id, meta=_evidence(sig))
    if sig.interview_at and job.status == JobStatus.INTERVIEW.value:
        job.interview_at = sig.interview_at
    sig.state = SIGNAL_APPLIED
    await db.flush()
    return sig


async def dismiss(db: AsyncSession, ws_id: uuid.UUID, signal_id: uuid.UUID) -> EmailSignal | None:
    sig = await _signal(db, ws_id, signal_id)
    if sig is None:
        return None
    if sig.state not in (SIGNAL_REVIEW, SIGNAL_SUGGESTED):
        raise SignalError("This email was already handled")
    sig.state = SIGNAL_DISMISSED
    await db.flush()
    return sig


async def add_to_board(
    db: AsyncSession, ws_id: uuid.UUID, signal_id: uuid.UUID, *, to_status: str | None,
    company: str | None = None, title: str | None = None,
) -> tuple[EmailSignal, uuid.UUID, bool] | None:
    """Turn a suggestion (or an unmatched review item) into a job. Returns (signal, job id, duplicate)."""
    sig = await _signal(db, ws_id, signal_id)
    if sig is None:
        return None
    if sig.state not in (SIGNAL_SUGGESTED, SIGNAL_REVIEW):
        raise SignalError("This email was already handled")
    target = to_status or sig.to_status or JobStatus.WISHLIST.value
    if target not in ADDABLE_STATUSES:
        raise SignalError("Pick a status")
    company = (company or sig.company or "").strip()
    title = (title or sig.role or "").strip()
    if not company:
        raise SignalError("Add the company name")
    result = await ingest_job(
        db, ws_id, company=company[:200], title=(title or "Unknown role")[:300], url=sig.job_url,
        description=sig.summary or "", source_hint="gmail", actor="gmail",
    )
    job = await _job(db, ws_id, result.job_id)
    if job is not None and target != job.status and not result.duplicate:
        await job_state.change_status(db, job, target, actor="user", ref_id=sig.message_id, meta=_evidence(sig))
    if job is not None and sig.interview_at and job.status == JobStatus.INTERVIEW.value:
        job.interview_at = sig.interview_at
    sig.job_id = result.job_id
    sig.to_status = target
    sig.state = SIGNAL_ADDED
    await db.flush()
    return sig, result.job_id, result.duplicate


async def undo(db: AsyncSession, ws_id: uuid.UUID, signal_id: uuid.UUID) -> EmailSignal | None:
    """Revert an automatic (or confirmed) move, if the card hasn't moved again since."""
    sig = await _signal(db, ws_id, signal_id)
    if sig is None:
        return None
    if sig.state != SIGNAL_APPLIED or not sig.prev_status or not sig.job_id:
        raise SignalError("Nothing to undo for this email")
    job = await _job(db, ws_id, sig.job_id)
    if job is None:
        raise SignalError("The job was deleted")
    if job.status != sig.to_status:
        raise SignalError("The card has moved since: change it on the board instead")
    await job_state.change_status(
        db, job, sig.prev_status, actor="user", ref_id=sig.message_id, meta={"source": "gmail", "undo": True},
    )
    sig.state = SIGNAL_UNDONE
    await db.flush()
    return sig
