import os
import re
import yaml
import httpx
import hashlib
import hmac
import logging
from datetime import datetime
from pathlib import Path
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.services import ai_schemas, llm
from app.services.latex_text import pdflatex_safe
from app.services.storage import upload_pdf

logger = logging.getLogger(__name__)


FORMATTING_RULES = (
    "\n\nFORMATTING RULES:\n"
    "- Never use em dashes (—), en dashes (–), or double/triple hyphens (--, ---) in any output text.\n"
    "- Never use hyphens as list bullets or separators — use numbering, asterisks, or punctuation instead.\n"
    "- Hyphens are allowed ONLY inside compound words or hyphenated terms "
    '(e.g. "state-of-the-art", "co-founder", "e-commerce").'
)

LATEX_OUTPUT_PROMPTS = {"tailor_resume", "generate_cover_letter", "pdf_to_latex", "rewrite_experience", "fix_latex"}


PROMPTS_PATHS = [
    Path(__file__).parent.parent / "config" / "prompts",          # backend/config/prompts/
    Path(os.getcwd()) / "config" / "prompts",                     # ./config/prompts/ (Docker mount)
    Path(__file__).parent.parent.parent / "config" / "prompts",   # ../config/prompts/
]


def load_prompt(prompt_name: str) -> dict:
    for base in PROMPTS_PATHS:
        prompt_path = base / f"{prompt_name}.yaml"
        if prompt_path.exists():
            break
    else:
        raise ValueError(f"Prompt not found: {prompt_name}")
    with open(prompt_path) as f:
        return yaml.safe_load(f)


def render_prompt(template: str, vars: dict) -> str:
    result = template
    for key, value in vars.items():
        result = result.replace(f"{{{{{key}}}}}", str(value))
    return result


def _latex_to_plain_text(source: str) -> str:
    """Strip LaTeX commands/comments down to a plain, lowercase text corpus for keyword matching."""
    text = re.sub(r"(?<!\\)%.*", " ", source)  # comments (unescaped % to end of line)
    text = re.sub(r"\\begin\{[^}]*\}|\\end\{[^}]*\}", " ", text)  # environments
    text = re.sub(r"\\[a-zA-Z@]+\*?", " ", text)  # command names (e.g. \section, \textbf, \item)
    text = text.replace("{", " ").replace("}", " ").replace("\\", " ")
    text = re.sub(r"\s+", " ", text)
    return text.strip().lower()


def _keyword_present(keyword: str, plain_text: str) -> bool:
    """Case-insensitive keyword match with alphanumeric boundaries so 'Go' does not match 'Google'.

    Tries several normalized forms of the keyword (raw, lowercased, suffix/version-stripped) so that
    "React.js" also matches text containing "React" or "React 18".
    """
    if not keyword or not keyword.strip():
        return False

    variants: set[str] = set()
    for raw in (keyword, keyword.lower()):
        raw = raw.strip()
        variants.add(raw)
        no_suffix = re.sub(r"\.(js|ts|jsx|tsx)$", "", raw)            # react.js -> react
        variants.add(no_suffix)
        no_version = re.sub(r"\s*\d+(?:\.\d+)?[a-z]*$", "", no_suffix)  # react 18 -> react
        variants.add(no_version)

    for v in variants:
        v = v.strip()
        if not v:
            continue
        if re.search(rf"(?<![A-Za-z0-9]){re.escape(v)}(?![A-Za-z0-9])", plain_text, re.IGNORECASE):
            return True
    return False


def _extract_section(latex: str, name: str) -> str | None:
    """Return the body of the first \\section{...<name>...} block, up to the next section or \\end{document}."""
    m = re.search(
        r"\\section\*?\{[^}]*" + re.escape(name) + r"[^}]*\}(.*?)(?=\\section\*?\{|\\end\{document\}|\Z)",
        latex,
        re.DOTALL,
    )
    return m.group(1) if m else None


_ARTIFACT_PLACEHOLDER_RE = re.compile(
    r"\[Image\s*#?\d*\]|!\[[^\]]*\]\([^)]*\)|\[Attachment[^\]]*\]|\[File[^\]]*\]",
    re.IGNORECASE,
)


def _strip_artifact_placeholders(text: str) -> str:
    """Strip chat-export/markdown artifacts (e.g. "[Image #1]", "![alt](url)") that sometimes
    ride along in pasted job descriptions or resume text and would otherwise get echoed
    verbatim into AI output."""
    if not text:
        return text
    cleaned = _ARTIFACT_PLACEHOLDER_RE.sub("", text)
    return re.sub(r"[ \t]{2,}", " ", cleaned)


def _is_latex_balanced(text: str) -> bool:
    """Cheap truncation signal: a complete LaTeX document has matching brace counts."""
    return text.count("{") == text.count("}")


def _replace_section(latex: str, name: str, new_body: str) -> str:
    """Replace the body of the first \\section{...<name>...} block with new_body."""
    pattern = (
        r"(\\section\*?\{[^}]*" + re.escape(name) + r"[^}]*\})"
        r"(.*?)(?=\\section\*?\{|\\end\{document\}|\Z)"
    )
    return re.sub(pattern, lambda m: m.group(1) + new_body, latex, count=1, flags=re.DOTALL)


async def call_ai(
    prompt_name: str,
    vars: dict[str, str | float | int],
    purpose: str = "custom",
    override_temperature: float | None = None,
    profile_block: str | None = None,
) -> dict:
    """Run a prompt on the first AI provider that answers (Cerebras, then DeepSeek: services/llm.py).

    Prompts listed in `ai_schemas.OUTPUTS` return structured data through a forced tool call and
    come back as validated JSON text in `content`; the rest return text (LaTeX, emails, answers).
    The result also says which provider and model answered, for the cost log.
    """
    providers = llm.configured_providers()
    if not providers:
        raise RuntimeError("AI not configured: set CEREBRAS_API_KEY (or DEEPSEEK_API_KEY)")

    prompt = load_prompt(prompt_name)
    system = prompt["system"]
    # The (per-user stable) profile block goes at the end of the system prompt so the providers'
    # prompt caching reuses this prefix across requests. Keep it out of the variable user_template:
    # anything variable before the profile would break the cache.
    if profile_block:
        system += profile_block
    is_latex_output = prompt_name in LATEX_OUTPUT_PROMPTS
    if not is_latex_output:
        system += FORMATTING_RULES

    render_vars = dict(vars)
    render_vars.setdefault("today_date", f"{datetime.now():%B %-d, %Y}")
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": render_prompt(prompt["user_template"], render_vars)},
    ]
    temperature = override_temperature if override_temperature is not None else prompt.get("temperature", 0.3)
    max_output = 16384 if is_latex_output else 8192
    spec = ai_schemas.OUTPUTS.get(prompt_name)

    def is_complete(content: str, finish_reason: str | None) -> bool:
        if finish_reason == "length":
            return False
        return not is_latex_output or _is_latex_balanced(content)

    errors: list[str] = []
    for i, provider in enumerate(providers):
        last = i == len(providers) - 1
        try:
            if spec:
                result = await llm.complete_structured(
                    provider, messages, spec,
                    temperature=temperature, max_output=max_output, accept_unvalidated=last,
                )
            else:
                result = await llm.complete_text(
                    provider, messages,
                    temperature=temperature, max_output=max_output, is_complete=is_complete,
                )
                result["content"] = _strip_artifact_placeholders(result["content"])
            if errors:
                logger.warning("AI %s answered by %s after: %s", prompt_name, provider.name, "; ".join(errors))
            return result
        except Exception as e:  # noqa: BLE001 - any failure moves on to the backup provider
            errors.append(f"{provider.name}: {str(e)[:300]}")
            logger.warning("AI provider %s failed for %s: %s", provider.name, prompt_name, str(e)[:300])
    if len(errors) == 1:
        raise RuntimeError(errors[0])
    raise RuntimeError("All AI providers failed. " + " | ".join(errors))


async def compile_latex(source: str) -> tuple[bool, bytes | str]:
    url = settings.LATEX_COMPILE_URL.rstrip("/")
    if not url:
        return False, "No LaTeX compiler configured"

    try:
        async with httpx.AsyncClient(timeout=60) as client:
            headers = {"Content-Type": "application/json"}
            if settings.LATEX_SHARED_SECRET:
                headers["x-shared-secret"] = settings.LATEX_SHARED_SECRET
            res = await client.post(
                f"{url}/compile",
                headers=headers,
                json={"source": pdflatex_safe(source)},
            )
            if res.status_code == 200:
                return True, res.content
            else:
                text = res.text[:1500]
                return False, f"Compile failed ({res.status_code}): {text}"
    except Exception as e:
        return False, f"Compile request failed: {str(e)}"


def count_pdf_pages(pdf_bytes: bytes) -> int:
    """Count pages in a pdflatex-generated PDF with no extra dependency.

    Counts the `/Type /Page` page objects while excluding the `/Type /Pages` page-tree
    node (the `\\b` boundary after "Page" does not match "Pages").
    """
    import re

    pages = re.findall(rb"/Type\s*/Page\b", pdf_bytes)
    if pages:
        return len(pages)
    # Fallback for producers that flatten the object dict: read /Count from the catalog.
    m = re.search(rb"/Count\s+(\d+)", pdf_bytes)
    return int(m.group(1)) if m else 1


async def log_ai_cost(
    db: AsyncSession,
    workspace_id: str,
    user_id: str,
    job_id: str | None,
    model_name: str,
    input_tokens: int,
    output_tokens: int,
    total_tokens: int,
    input_cost: float,
    output_cost: float,
    total_cost: float,
    purpose: str,
) -> None:
    from app.models.ai_cost_log import AICostLog, AIPurpose
    import uuid as _uuid

    purpose_map = {
        "resume_tailoring": AIPurpose.RESUME_TAILORING,
        "cover_letter": AIPurpose.COVER_LETTER,
        "resume_scoring": AIPurpose.RESUME_SCORING,
        "jd_parsing": AIPurpose.JD_PARSING,
        "ats_check": AIPurpose.ATS_CHECK,
        "custom": AIPurpose.CUSTOM,
        "builder_job_match": AIPurpose.CUSTOM,
        "builder_score": AIPurpose.CUSTOM,
        "builder_suggestions": AIPurpose.CUSTOM,
    }

    log = AICostLog(
        workspace_id=_uuid.UUID(workspace_id) if isinstance(workspace_id, str) else workspace_id,
        user_id=_uuid.UUID(user_id) if isinstance(user_id, str) else user_id,
        job_id=_uuid.UUID(job_id) if job_id else None,
        model_name=model_name,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        total_tokens=total_tokens,
        input_cost=input_cost,
        output_cost=output_cost,
        total_cost=total_cost,
        purpose=purpose_map.get(purpose, AIPurpose.CUSTOM),
    )
    db.add(log)
    await db.flush()


class AIBudgetExceeded(Exception):
    """The workspace has used up its monthly AI allowance (per-user admin cap or instance default)."""


async def check_ai_budget(db: AsyncSession, workspace_id: str, role: str = "user") -> None:
    """Raise AIBudgetExceeded if this workspace's AI spend this calendar month (UTC) has reached
    its cap. The cap is the admin's per-user override if set, otherwise the instance default;
    no cap at all means unlimited. Admins are exempt: the operator pays for the instance anyway
    and must not be locked out of their own tools by a cap meant for other people."""
    from datetime import timezone
    from sqlalchemy import func, select
    import uuid as _uuid
    from app.models.ai_cost_log import AICostLog
    from app.models.workspace import Workspace
    from app.services import instance_settings

    if role == "admin":
        return
    ws = await db.get(Workspace, _uuid.UUID(workspace_id))
    if ws is None:
        return
    cap = ws.admin_ai_cap_usd
    if cap is None:
        cap = (await instance_settings.get_all(db))["default_ai_monthly_cap_usd"]
    if cap is None:
        return
    now = datetime.now(timezone.utc)
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    spent = (
        await db.execute(
            select(func.coalesce(func.sum(AICostLog.total_cost), 0)).where(
                AICostLog.workspace_id == ws.id, AICostLog.created_at >= month_start
            )
        )
    ).scalar_one()
    if spent >= cap:
        raise AIBudgetExceeded("Monthly AI limit reached. Ask the instance admin to raise it.")


def classify_ai_error(exc: BaseException) -> str:
    """Coarse bucket for the admin failure log. Based on the exception only, never on user content."""
    text = str(exc).lower()
    if isinstance(exc, httpx.TimeoutException) or "timed out" in text:
        return "timeout"
    if isinstance(exc, (httpx.ConnectError, httpx.RemoteProtocolError)) or "connection error" in text:
        return "connection"
    if "not configured" in text:
        return "not_configured"
    if "cut off" in text:
        return "truncated"
    if "error 402" in text or "insufficient" in text or "balance" in text:
        return "out_of_credit"
    if "did not match the schema" in text:
        return "invalid_output"
    if "error 429" in text or "busy" in text:
        return "rate_limited"
    if "error 401" in text or "error 403" in text:
        return "auth"
    if "error 5" in text:
        return "provider_error"
    return "error"


async def record_ai_failure(workspace_id, user_id, purpose: str, exc: BaseException) -> None:
    """Persist a failed AI call for the admin dashboard.

    Uses its own session and commits immediately: the request's session is rolled back when the
    exception propagates, which would otherwise take this row with it. Best effort, never raises.
    """
    import logging
    import uuid as _uuid
    from app.database import async_session_factory
    from app.models.admin import AIFailureLog

    def _uid(v):
        if v is None or isinstance(v, _uuid.UUID):
            return v
        return _uuid.UUID(str(v))

    try:
        async with async_session_factory() as session:
            session.add(
                AIFailureLog(
                    workspace_id=_uid(workspace_id),
                    user_id=_uid(user_id),
                    purpose=(purpose or "custom")[:64],
                    error_kind=classify_ai_error(exc),
                    message=str(exc)[:300],
                )
            )
            await session.commit()
    except Exception:
        logging.getLogger(__name__).exception("could not record AI failure")


async def check_entitlement(db: AsyncSession, workspace_id: str, job_id: str | None = None) -> bool:
    # JobForge is free: there is no trial cap on tailored applications. Kept as the single gate the
    # AI routes call, so a future limit only has to change this function.
    from app.models.workspace import Workspace
    from sqlalchemy import select
    import uuid as _uuid

    ws_result = await db.execute(
        select(Workspace).where(Workspace.id == _uuid.UUID(workspace_id))
    )
    return ws_result.scalar_one_or_none() is not None
