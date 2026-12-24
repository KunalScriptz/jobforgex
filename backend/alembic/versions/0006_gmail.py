"""gmail: connected mailboxes and the emails read from them

Revision ID: 0006_gmail
Revises: 0005_discovery
Create Date: 2026-12-24

Expand-only and idempotent: two new tables, nothing dropped or changed.
"""
from alembic import op

revision = "0006_gmail"
down_revision = "0005_discovery"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS gmail_connections (
            id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            workspace_id      UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            google_email      VARCHAR(320) NOT NULL,
            refresh_token_enc TEXT NOT NULL,
            history_id        VARCHAR(40),
            status            VARCHAR(20) NOT NULL DEFAULT 'active',
            backfill_done     BOOLEAN NOT NULL DEFAULT false,
            last_sync_at      TIMESTAMPTZ,
            last_error        TEXT,
            last_summary      JSONB,
            created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_gmail_connections_workspace ON gmail_connections (workspace_id)")

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS email_signals (
            id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            workspace_id  UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            source        VARCHAR(20) NOT NULL DEFAULT 'gmail',
            message_id    VARCHAR(100) NOT NULL,
            thread_id     VARCHAR(100),
            mailbox       VARCHAR(320),
            from_name     VARCHAR(200),
            from_email    VARCHAR(320),
            subject       VARCHAR(500),
            received_at   TIMESTAMPTZ,
            kind          VARCHAR(30),
            confidence    NUMERIC(4,3),
            summary       VARCHAR(400),
            company       VARCHAR(200),
            role          VARCHAR(300),
            job_url       VARCHAR(1000),
            interview_at  TIMESTAMPTZ,
            job_id        UUID REFERENCES jobs(id) ON DELETE SET NULL,
            to_status     VARCHAR(20),
            prev_status   VARCHAR(20),
            state         VARCHAR(12) NOT NULL DEFAULT 'pending',
            created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_email_signals_message ON email_signals (workspace_id, source, message_id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_email_signals_workspace_state ON email_signals (workspace_id, state, received_at)"
    )
    op.execute("CREATE INDEX IF NOT EXISTS idx_email_signals_job ON email_signals (job_id, received_at)")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS email_signals")
    op.execute("DROP TABLE IF EXISTS gmail_connections")
