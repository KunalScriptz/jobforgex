import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Index, Numeric, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base

# Connection status
GMAIL_ACTIVE = "active"
GMAIL_ERROR = "error"  # last sync failed; retried on the next run
GMAIL_REVOKED = "revoked"  # Google refused the refresh token: the user must reconnect

# What happened to an email (email_signals.state)
SIGNAL_PENDING = "pending"  # picked up but not read by the AI yet (per-run cap)
SIGNAL_APPLIED = "applied"  # the card was moved automatically
SIGNAL_REVIEW = "review"  # a likely update the user confirms or dismisses
SIGNAL_SUGGESTED = "suggested"  # a job that isn't on the board yet
SIGNAL_LOGGED = "logged"  # about a tracked job, nothing to change: shown on its timeline
SIGNAL_ADDED = "added"  # a suggestion the user added to the board
SIGNAL_DISMISSED = "dismissed"
SIGNAL_UNDONE = "undone"  # an automatic move the user reverted
SIGNAL_IGNORED = "ignored"  # not about a job application
SIGNAL_STATES = (
    SIGNAL_PENDING, SIGNAL_APPLIED, SIGNAL_REVIEW, SIGNAL_SUGGESTED, SIGNAL_LOGGED,
    SIGNAL_ADDED, SIGNAL_DISMISSED, SIGNAL_UNDONE, SIGNAL_IGNORED,
)


class GmailConnection(Base):
    """One connected Gmail mailbox per workspace. The refresh token is stored encrypted."""

    __tablename__ = "gmail_connections"
    __table_args__ = (Index("uq_gmail_connections_workspace", "workspace_id", unique=True),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    google_email: Mapped[str] = mapped_column(String(320), nullable=False)
    refresh_token_enc: Mapped[str] = mapped_column(Text, nullable=False)
    # Gmail's history cursor: the next sync asks only for messages added after it.
    history_id: Mapped[str | None] = mapped_column(String(40), nullable=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default=GMAIL_ACTIVE, server_default=GMAIL_ACTIVE)
    backfill_done: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    last_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_summary: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class EmailSignal(Base):
    """One email read from a connected mailbox and what JobForge made of it.

    Only job-related emails keep their subject and summary; the body itself is never stored."""

    __tablename__ = "email_signals"
    __table_args__ = (
        Index("uq_email_signals_message", "workspace_id", "source", "message_id", unique=True),
        Index("idx_email_signals_workspace_state", "workspace_id", "state", "received_at"),
        Index("idx_email_signals_job", "job_id", "received_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    source: Mapped[str] = mapped_column(String(20), nullable=False, default="gmail", server_default="gmail")
    message_id: Mapped[str] = mapped_column(String(100), nullable=False)
    thread_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    mailbox: Mapped[str | None] = mapped_column(String(320), nullable=True)
    from_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    from_email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    subject: Mapped[str | None] = mapped_column(String(500), nullable=True)
    received_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # rejection | next_step | interview | offer | applied_confirmation | new_job | other
    kind: Mapped[str | None] = mapped_column(String(30), nullable=True)
    confidence: Mapped[float | None] = mapped_column(Numeric(4, 3), nullable=True)
    summary: Mapped[str | None] = mapped_column(String(400), nullable=True)
    company: Mapped[str | None] = mapped_column(String(200), nullable=True)
    role: Mapped[str | None] = mapped_column(String(300), nullable=True)
    job_url: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    interview_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    job_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("jobs.id", ondelete="SET NULL"), nullable=True
    )
    to_status: Mapped[str | None] = mapped_column(String(20), nullable=True)
    prev_status: Mapped[str | None] = mapped_column(String(20), nullable=True)
    state: Mapped[str] = mapped_column(String(12), nullable=False, default=SIGNAL_PENDING, server_default=SIGNAL_PENDING)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
