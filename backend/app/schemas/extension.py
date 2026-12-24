from pydantic import BaseModel, Field, field_validator
from typing import Optional
from uuid import UUID
from datetime import datetime


class ExtensionTokenCreate(BaseModel):
    label: str = ""


class ExtensionTokenOut(BaseModel):
    id: UUID
    user_id: UUID
    workspace_id: UUID
    label: str
    token_prefix: str
    last_used_at: Optional[datetime] = None
    created_at: datetime

    model_config = {"from_attributes": True}


class ExtensionTokenCreatedOut(BaseModel):
    id: UUID
    token: str
    prefix: str
    label: str


class ExtensionJobCreate(BaseModel):
    company: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=200)
    url: Optional[str] = Field(None, max_length=1000)
    description: Optional[str] = Field(None, max_length=100000)
    location: Optional[str] = Field(None, max_length=200)
    # What the extension thinks the board is (its hostname or a known board name). Only honoured
    # when it names a board we recognise; the URL is the primary signal.
    source: Optional[str] = Field(None, max_length=100)
    apply_url: Optional[str] = Field(None, max_length=1000)

    # Scraped text is often longer than our limits (LinkedIn titles with badges, multi-city
    # locations, tracking-heavy URLs). Trim instead of rejecting the whole save with a 400.
    @field_validator("company", "title", "url", "description", "location", "source", "apply_url", mode="before")
    @classmethod
    def _trim(cls, v, info):
        if not isinstance(v, str):
            return v
        v = v.strip()
        limit = cls.model_fields[info.field_name].metadata
        max_len = next((m.max_length for m in limit if getattr(m, "max_length", None)), None)
        return v[:max_len] if max_len else v
