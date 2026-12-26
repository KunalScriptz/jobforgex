"""Compile a generated document, repairing the LaTeX when pdflatex rejects it.

First the free, rule-based escaping fixes (latex_text.escape_stray_specials); if that is not enough,
one AI call that gets the compiler's error. An AI fix is only kept if it compiles and says the same
thing as before."""

import difflib
import logging
import re
import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from app.services import ai as ai_service
from app.services.latex_text import escape_stray_specials

logger = logging.getLogger(__name__)

MIN_SAME_TEXT = 0.95


def _is_latex_error(ok: bool, result: bytes | str) -> bool:
    """pdflatex rejected the source, as opposed to the compile server being down."""
    return not ok and str(result).startswith("Compile failed (400)")


def _strip_fences(text: str) -> str:
    text = re.sub(r"^\s*```[a-zA-Z]*\s*\n", "", text)
    return re.sub(r"\n```\s*$", "", text).strip()


def _same_text(before: str, after: str) -> bool:
    a, b = (ai_service._latex_to_plain_text(s).split() for s in (before, after))
    return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() >= MIN_SAME_TEXT


async def compile_or_repair(
    db: AsyncSession, source: str, *, workspace_id: uuid.UUID, user: dict, job_id: uuid.UUID | None,
) -> tuple[bool, bytes | str, str]:
    """(ok, pdf or error, the source that produced it)."""
    ok, result = await ai_service.compile_latex(source)
    if not _is_latex_error(ok, result):
        return ok, result, source

    escaped = escape_stray_specials(source)
    if escaped != source:
        ok, retry = await ai_service.compile_latex(escaped)
        if ok:
            return True, retry, escaped
        if _is_latex_error(ok, retry):
            result = retry

    try:
        await ai_service.check_ai_budget(db, str(workspace_id), user.get("role", "user"))
    except ai_service.AIBudgetExceeded:
        return False, result, source
    try:
        res = await ai_service.call_ai("fix_latex", {"error": str(result), "latex": escaped}, purpose="custom")
    except Exception as e:  # noqa: BLE001 - the original compile error is what the user needs to see
        await ai_service.record_ai_failure(workspace_id, user["user_id"], "custom", e)
        return False, result, source
    await ai_service.log_ai_cost(
        db, workspace_id=str(workspace_id), user_id=user["user_id"], job_id=str(job_id) if job_id else None,
        purpose="custom",
        **{k: res[k] for k in ("model_name", "input_tokens", "output_tokens", "total_tokens",
                               "input_cost", "output_cost", "total_cost")},
    )
    fixed = escape_stray_specials(_strip_fences(res["content"]))
    if not _same_text(escaped, fixed):
        logger.warning("AI LaTeX repair changed the document's text; discarded")
        return False, result, source
    ok, pdf = await ai_service.compile_latex(fixed)
    return (True, pdf, fixed) if ok else (False, result, source)
