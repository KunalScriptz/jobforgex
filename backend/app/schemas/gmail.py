import uuid
from datetime import datetime

from pydantic import BaseModel, Field


class GmailStatus(BaseModel):
    configured: bool
    connected: bool
    google_email: str | None = None
    status: str | None = None
    backfill_done: bool = False
    last_sync_at: datetime | None = None
    last_error: str | None = None
    last_summary: dict | None = None
    review: int = 0
    suggested: int = 0
    pending: int = 0
    updated_7d: int = 0


class EmailSignalOut(BaseModel):
    id: uuid.UUID
    state: str
    kind: str | None = None
    confidence: float | None = None
    from_name: str | None = None
    from_email: str | None = None
    subject: str | None = None
    summary: str | None = None
    company: str | None = None
    role: str | None = None
    job_url: str | None = None
    received_at: datetime | None = None
    interview_at: datetime | None = None
    to_status: str | None = None
    prev_status: str | None = None
    job_id: uuid.UUID | None = None
    job_company: str | None = None
    job_title: str | None = None
    job_status: str | None = None
    gmail_url: str | None = None


class ConfirmIn(BaseModel):
    job_id: uuid.UUID | None = None
    to_status: str | None = Field(default=None, max_length=20)


class AddIn(BaseModel):
    to_status: str | None = Field(default=None, max_length=20)
    company: str | None = Field(default=None, max_length=200)
    title: str | None = Field(default=None, max_length=300)


class AddOut(BaseModel):
    signal: EmailSignalOut
    job_id: uuid.UUID
    duplicate: bool
