"""Output schemas for the prompts that return structured data.

Each structured prompt gets one Pydantic model. `services/llm.py` sends it to the model as a forced
tool call (strict on Cerebras, so the reply is guaranteed to match), then validates the arguments
with the same model. The prompts describe the task; the shape lives here, so prompts no longer
spell out JSON skeletons.

Strict schemas accept only a subset of JSON Schema (see `strict_json_schema`): every field is
required, every object closes with `additionalProperties: false`, and there is no `minItems` /
`maxLength` / `pattern`. Counts like "3-6 items" therefore go in field descriptions, and scores are
clamped on validation as well as bounded in the schema, because the backup provider doesn't
enforce the schema.
"""
from __future__ import annotations

import copy
from dataclasses import dataclass
from typing import Annotated, Any, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, WithJsonSchema


def _clamp_score(v: Any) -> int:
    try:
        n = int(round(float(v)))
    except (TypeError, ValueError, OverflowError):
        return 0
    return max(0, min(100, n))


Score = Annotated[int, BeforeValidator(_clamp_score), WithJsonSchema({"type": "integer", "minimum": 0, "maximum": 100})]


class _Out(BaseModel):
    model_config = ConfigDict(extra="ignore")


# --------------------------------------------------------------------------- ats_score
class FormatChecks(_Out):
    single_column: bool
    standard_sections: bool
    standard_fonts: bool
    no_tables_or_graphics: bool


class AtsReport(_Out):
    base_score: Score = Field(description="The resume's standalone quality: structure, formatting, clarity, quantified impact, section completeness. Ignore the job description here.")
    jd_keywords: list[str] = Field(description="The job description's hard technical keywords, in bare canonical form.")
    format_checks: FormatChecks
    summary: str = Field(description="One sentence on overall ATS-readiness and the single biggest formatting or content gap.")
    suggestions: list[str] = Field(description="3 to 5 concrete changes that make the resume more ATS- and recruiter-friendly.")


# --------------------------------------------------------------------------- resume_scorer
class ResumeScore(_Out):
    score: Score = Field(description="Overall fit of the resume for this job.")
    keyword_score: Score
    responsibility_score: Score
    bullet_impact: Score
    summary_quality: Score
    skills_ordering: Score
    relocation_clarity: Score = Field(description="100 when relocation is not relevant to this job.")
    ats_score: Score
    strengths: list[str] = Field(description="3 to 6 short strings on what the resume does well.")
    gaps: list[str] = Field(description="3 to 6 short strings on what is missing or weak.")
    missing_keywords: list[str] = Field(description="Up to 15 job technologies or tools not found in the resume.")
    missing_metrics: list[str] = Field(description="Up to 5 bullets that would benefit from quantified outcomes.")
    summary: str = Field(description="2 to 3 sentence overall assessment, written like a recruiter's quick note.")


# --------------------------------------------------------------------------- extract_insights
Tri = Literal["yes", "no", "unknown"]


class JdInsights(_Out):
    keywords: list[str] = Field(description="15 to 30 short, high-value ATS keywords, skills, tools and frameworks that literally appear in the job description.")
    hard_skills: list[str] = Field(description="8 to 15 concrete technical skills.")
    soft_skills: list[str] = Field(description="3 to 8 interpersonal or leadership traits mentioned.")
    responsibilities: list[str] = Field(description="5 to 10 short bullets summarising day-to-day duties.")
    qualifications: list[str] = Field(description="5 to 10 short bullets: education, experience, certifications.")
    seniority: Literal["intern", "junior", "mid", "senior", "staff", "principal", "unknown"]
    remote: Literal["remote", "hybrid", "onsite", "unknown"]
    visa_sponsorship: Tri
    visa_notes: str = Field(description="The job description's wording about sponsorship, work authorization, clearance or citizenship; empty string if none.")
    language_required: Tri
    language_notes: str = Field(description="Required non-English language(s) and level, e.g. 'German C1'; empty string if none.")
    summary: str = Field(description="1 to 2 sentence plain-English overview of the role.")


# --------------------------------------------------------------------------- discovery_fit
class PostingScore(_Out):
    id: str = Field(description="The posting id exactly as given in its marker.")
    score: Score
    reason: str = Field(description="Why, in at most 140 characters.")


class DiscoveryScores(_Out):
    scores: list[PostingScore] = Field(description="One entry per posting, every posting id exactly once.")


# --------------------------------------------------------------------------- resume_chat
class ResumeChatReply(_Out):
    answer: str = Field(description="Your reply, in first person as the candidate. Plain text, no markdown.")
    updated: str | None = Field(description="Only for an edit request that you could make cleanly: the complete updated LaTeX document. Otherwise null.")


# --------------------------------------------------------------------------- builder_*
Impact = Literal["High", "Medium", "Low"]


class CoverageBucket(_Out):
    score: Score
    impact: Impact
    not_covered: list[str]
    covered: list[str]


class TitleBucket(_Out):
    score: Score
    impact: Impact
    resume_title: str
    target_title: str


class MatchBuckets(_Out):
    qualifications: CoverageBucket = Field(description="Required qualifications the resume misses / demonstrates. Impact High.")
    responsibilities: CoverageBucket = Field(description="Impact Medium.")
    keywords: CoverageBucket = Field(description="not_covered: 8 to 15 high-value missing keywords; covered: up to 10 present. Impact Low.")
    job_title: TitleBucket = Field(description="Impact Low.")


class JobMatch(_Out):
    overall: Score
    overall_label: Literal["Poor", "Fair", "Good", "Great"]
    overall_summary: str = Field(description="1 to 2 sentence overall assessment.")
    buckets: MatchBuckets


class QualityCheck(_Out):
    status: Literal["Great", "Ok", "Add"]
    note: str


class ContentQuality(_Out):
    score: Score
    metrics: QualityCheck
    no_repetitive_verbs: QualityCheck
    no_repetitive_bullets: QualityCheck
    no_buzzwords: QualityCheck


class ContentLength(_Out):
    score: Score
    note: str = Field(description="One sentence: too short, just right or too long, per section.")


class BuilderScore(_Out):
    content_quality: ContentQuality
    content_length: ContentLength


class SuggestionPatch(_Out):
    path: str = Field(description="Dot path into the resume content, with array indexes, e.g. 'contact.phone' or 'work.0.bullets'.")
    op: Literal["set", "append"] = Field(description="'append' adds an item to a list.")
    value: str | list[str] = Field(description="The new value, or the item to append.")


class Suggestion(_Out):
    id: str = Field(description="Stable slug.")
    section: Literal["contact", "about", "work", "education", "skills", "projects", "certifications", "links", "volunteer"]
    title: str = Field(description="Short imperative headline, e.g. 'Add phone number to contact'.")
    body: str = Field(description="1 to 2 sentence rationale grounded in the job description.")
    tags: list[Literal["Missing Info", "Tailor Resume", "Stay Relevant"]]
    patch: SuggestionPatch


class BuilderSuggestions(_Out):
    suggestions: list[Suggestion] = Field(description="8 to 15 suggestions across sections.")


# --------------------------------------------------------------------------- gmail_triage
def _clamp_unit(v: Any) -> float:
    try:
        n = float(v)
    except (TypeError, ValueError, OverflowError):
        return 0.0
    return max(0.0, min(1.0, n))


Confidence = Annotated[float, BeforeValidator(_clamp_unit), WithJsonSchema({"type": "number", "minimum": 0, "maximum": 1})]
EmailKind = Literal["rejection", "next_step", "interview", "offer", "applied_confirmation", "new_job", "other"]


class EmailVerdict(_Out):
    email_id: str = Field(description="The id from the email's <<<EMAIL id=...>>> marker, e.g. 'E3'.")
    kind: EmailKind = Field(description=(
        "rejection: the employer declines. next_step: moving forward without a scheduled interview yet "
        "(assessment, take-home, recruiter screen request, 'we'd like to learn more'). interview: an "
        "interview is scheduled or being scheduled. offer: a job offer. applied_confirmation: an "
        "automatic 'we received your application'. new_job: a recruiter or employer reaching out about "
        "a specific role the candidate hasn't applied to. other: anything else (newsletters, job alerts "
        "listing many jobs, marketing, personal mail)."
    ))
    confidence: Confidence = Field(description="0 to 1: how sure you are about kind AND job_id together.")
    job_id: str | None = Field(description="The J-id of the tracked job this email is about, only when company (and role, if the email names one) clearly match. Otherwise null.")
    company: str = Field(description="The hiring company's name as written in the email, or empty.")
    role: str = Field(description="The job title the email is about, or empty.")
    summary: str = Field(description="One short sentence for the candidate, at most 160 characters, e.g. 'Declined after the first round.'")
    interview_at: str | None = Field(description="For interview emails with a specific date and time: ISO 8601 with the UTC offset given or implied by the email, e.g. '2027-01-08T15:00:00+05:30'. Otherwise null.")
    job_url: str | None = Field(description="For new_job: the link to the job posting if the email has one. Otherwise null.")


class GmailTriage(_Out):
    emails: list[EmailVerdict] = Field(description="Exactly one verdict per email.")


# --------------------------------------------------------------------------- registry
@dataclass(frozen=True)
class OutputSpec:
    tool_name: str
    description: str
    model: type[BaseModel]


OUTPUTS: dict[str, OutputSpec] = {
    "ats_score": OutputSpec("submit_ats_report", "Submit the ATS analysis of the resume.", AtsReport),
    "resume_scorer": OutputSpec("submit_resume_score", "Submit the recruiter-style score of the resume against the job.", ResumeScore),
    "extract_insights": OutputSpec("submit_jd_insights", "Submit the structured insights extracted from the job description.", JdInsights),
    "discovery_fit": OutputSpec("submit_fit_scores", "Submit a fit score for every posting.", DiscoveryScores),
    "resume_chat": OutputSpec("reply", "Reply to the user, with the updated LaTeX when they asked for an edit.", ResumeChatReply),
    "builder_job_match": OutputSpec("submit_job_match", "Submit the resume-to-job match analysis.", JobMatch),
    "builder_score": OutputSpec("submit_content_audit", "Submit the resume content audit.", BuilderScore),
    "builder_suggestions": OutputSpec("submit_suggestions", "Submit the resume edit suggestions.", BuilderSuggestions),
    "gmail_triage": OutputSpec("submit_email_verdicts", "Submit one verdict for every email.", GmailTriage),
}

# Not part of strict mode (or not enforced by it); dropped from the generated schemas.
_UNSUPPORTED = {"minItems", "maxItems", "minLength", "maxLength", "pattern", "format", "uniqueItems", "title", "default"}


def strict_json_schema(model: type[BaseModel]) -> dict:
    """The model's JSON Schema, reshaped for strict structured outputs / strict tool calls.

    `$ref`s are inlined (none of these schemas is recursive): Pydantic puts a `description` next to
    a `$ref`, which strict validators may refuse.
    """
    raw = copy.deepcopy(model.model_json_schema())
    defs = raw.pop("$defs", {})

    def walk(node: Any) -> Any:
        if isinstance(node, list):
            return [walk(v) for v in node]
        if not isinstance(node, dict):
            return node
        if "$ref" in node:
            target = copy.deepcopy(defs[node["$ref"].rsplit("/", 1)[-1]])
            extra = {k: v for k, v in node.items() if k != "$ref"}
            node = {**target, **extra}
        out = {k: v for k, v in node.items() if k not in _UNSUPPORTED}
        if isinstance(out.get("properties"), dict):
            out["properties"] = {name: walk(prop) for name, prop in out["properties"].items()}
            out["type"] = "object"
            out["additionalProperties"] = False
            out["required"] = list(out["properties"])
        if "items" in out:
            out["items"] = walk(out["items"])
        if "anyOf" in out:
            out["anyOf"] = walk(out["anyOf"])
        return out

    return walk(raw)
