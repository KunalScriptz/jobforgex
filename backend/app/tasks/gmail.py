"""Gmail sync tasks: every connected mailbox every 15 minutes (beat, only when FEATURE_GMAIL), plus
one connection right after it connects or on "Sync now".

Runs on the default queue (the general worker). A Redis lock per connection keeps two syncs of
the same mailbox from overlapping. A sync cut short (e.g. by a deploy) leaves its lock behind: the
worker drops those when it starts, and LOCK_TTL_S covers the rest.
"""
import asyncio
import uuid

from celery.signals import worker_ready
from celery.utils.log import get_task_logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.celery_app import celery_app
from app.config import settings
from app.models.gmail import GMAIL_REVOKED, GmailConnection
from app.services import gmail_sync, ratelimit

logger = get_task_logger(__name__)

LOCK_TTL_S = 20 * 60
LOCK_PREFIX = "gmail-sync-run:"


@worker_ready.connect
def _drop_stale_locks(sender=None, **_kwargs) -> None:
    """Only the general worker runs these syncs and there is one of it, so at start none can be running."""
    try:
        queues = {q.name for q in sender.task_consumer.queues}
    except AttributeError:
        return
    if "celery" in queues:
        ratelimit.release_claims(LOCK_PREFIX)


async def _sync_one(db, conn: GmailConnection) -> dict:
    lock = f"{LOCK_PREFIX}{conn.id}"
    if not ratelimit.claim_once(lock, LOCK_TTL_S):
        return {"skipped": "already_running"}
    try:
        from app.models.user_role import UserRole

        # Admins are exempt from the monthly AI cap, same as in the app.
        roles = (await db.execute(select(UserRole.role).where(UserRole.user_id == conn.user_id))).scalars().all()
        role = "admin" if "admin" in roles else "user"
        return await gmail_sync.sync_connection(db, conn, role=role)
    finally:
        ratelimit.release_claim(lock)


def _run(coro_factory):
    async def go():
        engine = create_async_engine(settings.DATABASE_URL, poolclass=NullPool)
        try:
            async with async_sessionmaker(engine, expire_on_commit=False)() as db:
                return await coro_factory(db)
        finally:
            await engine.dispose()

    loop = asyncio.new_event_loop()
    try:
        return loop.run_until_complete(go())
    finally:
        loop.close()


@celery_app.task(name="app.tasks.gmail.sync_all_gmail")
def sync_all_gmail() -> dict:
    if not settings.FEATURE_GMAIL:
        return {"error": "feature_off"}

    async def work(db):
        summary = {"connections": 0, "synced": 0, "skipped": 0}
        conns = list(
            (await db.execute(select(GmailConnection).where(GmailConnection.status != GMAIL_REVOKED))).scalars()
        )
        for conn in conns:
            summary["connections"] += 1
            result = await _sync_one(db, conn)
            summary["skipped" if "skipped" in result else "synced"] += 1
        return summary

    result = _run(work)
    logger.info("gmail sync: %s", result)
    return result


@celery_app.task(name="app.tasks.gmail.sync_gmail_connection")
def sync_gmail_connection(connection_id: str) -> dict:
    if not settings.FEATURE_GMAIL:
        return {"error": "feature_off"}

    async def work(db):
        conn = await db.get(GmailConnection, uuid.UUID(connection_id))
        if conn is None:
            return {"error": "not_found"}
        return await _sync_one(db, conn)

    return _run(work)
