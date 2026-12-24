"""LLM providers: Cerebras first, DeepSeek as the backup.

Both speak the OpenAI chat-completions dialect. `AI_PROVIDER_ORDER` sets the order, and a provider
without an API key is skipped. A request goes to the first provider; if it fails (out of credit,
rate limited after retries, down, cut off twice, or a structured reply that won't validate), the
same request goes to the next one.

Structured output uses a forced tool call: the output schema (`ai_schemas.OUTPUTS`) is the one
tool's parameters and `tool_choice` names it, so the model must answer by calling it. On Cerebras the
tool is `strict`, which constrains decoding to the schema. DeepSeek gets the same tool without
`strict` (that needs its beta endpoint), and if it refuses the tool request it is asked for JSON mode
with the schema in the prompt. Every structured reply is validated with the Pydantic model either way.
"""
from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass, field
from typing import Any

import httpx
from pydantic import ValidationError

from app.config import settings
from app.services.ai_schemas import OutputSpec, strict_json_schema

logger = logging.getLogger(__name__)

RETRY_STATUSES = {429, 500, 502, 503, 504}
MAX_ATTEMPTS = 3
TIMEOUT_S = 180


class ProviderError(RuntimeError):
    """One provider failed this request; the caller may try the next one."""


@dataclass(frozen=True)
class Provider:
    name: str
    base_url: str
    api_key: str
    model: str
    input_price: float
    output_price: float
    cache_hit_price: float | None = None  # None: cached input billed like any input
    strict_tools: bool = False
    # gpt-oss counts its reasoning against the output budget, so it needs headroom on top.
    reasoning_headroom: int = 0
    max_output_cap: int | None = None
    token_field: str = "max_tokens"
    extra_body: dict = field(default_factory=dict)


def _cerebras() -> Provider:
    return Provider(
        name="cerebras",
        base_url=settings.CEREBRAS_BASE_URL.rstrip("/"),
        api_key=settings.CEREBRAS_API_KEY.strip(),
        model=settings.CEREBRAS_MODEL,
        input_price=settings.CEREBRAS_INPUT_PRICE_PER_1M,
        output_price=settings.CEREBRAS_OUTPUT_PRICE_PER_1M,
        strict_tools=True,
        reasoning_headroom=8192,
        max_output_cap=settings.CEREBRAS_MAX_COMPLETION_TOKENS,
        token_field="max_completion_tokens",
        # "hidden": the model still reasons, but the reasoning text isn't sent back to us.
        extra_body={"reasoning_effort": settings.CEREBRAS_REASONING_EFFORT, "reasoning_format": "hidden"},
    )


def _deepseek() -> Provider:
    return Provider(
        name="deepseek",
        base_url=settings.DEEPSEEK_BASE_URL.rstrip("/"),
        api_key=settings.DEEPSEEK_API_KEY.strip(),
        model=settings.DEEPSEEK_MODEL,
        input_price=settings.DEEPSEEK_INPUT_PRICE_PER_1M,
        output_price=settings.DEEPSEEK_OUTPUT_PRICE_PER_1M,
        cache_hit_price=settings.DEEPSEEK_CACHE_HIT_PRICE_PER_1M,
    )


_FACTORIES = {"cerebras": _cerebras, "deepseek": _deepseek}


def configured_providers() -> list[Provider]:
    """Providers in `AI_PROVIDER_ORDER` that have an API key."""
    out = []
    for name in (n.strip().lower() for n in settings.AI_PROVIDER_ORDER.split(",")):
        factory = _FACTORIES.get(name)
        if factory and not any(p.name == name for p in out):
            p = factory()
            if p.api_key:
                out.append(p)
    return out


def any_provider_configured() -> bool:
    return bool(configured_providers())


# --------------------------------------------------------------------------- HTTP
async def _post(provider: Provider, body: dict) -> dict:
    """One chat-completions request, retried on rate limits, 5xx and connection errors."""
    last: Exception | None = None
    for attempt in range(MAX_ATTEMPTS):
        try:
            async with httpx.AsyncClient(timeout=TIMEOUT_S) as client:
                res = await client.post(
                    f"{provider.base_url}/chat/completions",
                    headers={"Content-Type": "application/json", "Authorization": f"Bearer {provider.api_key}"},
                    json=body,
                )
            if res.status_code == 200:
                return res.json()
            last = ProviderError(f"{provider.name} error {res.status_code}: {res.text[:300]}")
            if res.status_code not in RETRY_STATUSES:
                raise last
        except (httpx.TimeoutException, httpx.ConnectError, httpx.RemoteProtocolError) as e:
            last = ProviderError(f"{provider.name} connection error: {e}")
        if attempt < MAX_ATTEMPTS - 1:
            await asyncio.sleep((2 ** attempt) * 1.5)
    raise last or ProviderError(f"{provider.name} request failed")


def _usage_and_cost(provider: Provider, data: dict) -> dict:
    usage = data.get("usage") or {}
    in_tok = int(usage.get("prompt_tokens") or 0)
    out_tok = int(usage.get("completion_tokens") or 0)
    cache_hit = int(
        usage.get("prompt_cache_hit_tokens")
        or (usage.get("prompt_tokens_details") or {}).get("cached_tokens")
        or 0
    )
    hit_price = provider.cache_hit_price if provider.cache_hit_price is not None else provider.input_price
    in_cost = (max(in_tok - cache_hit, 0) * provider.input_price + cache_hit * hit_price) / 1_000_000
    out_cost = out_tok * provider.output_price / 1_000_000
    return {
        "input_tokens": in_tok,
        "cache_hit_tokens": cache_hit,
        "output_tokens": out_tok,
        "total_tokens": in_tok + out_tok,
        "input_cost": in_cost,
        "output_cost": out_cost,
        "total_cost": in_cost + out_cost,
        "model_name": provider.model,
        "provider": provider.name,
    }


def _body(provider: Provider, messages: list[dict], temperature: float, max_output: int) -> dict:
    budget = max_output + provider.reasoning_headroom
    if provider.max_output_cap:
        budget = min(budget, provider.max_output_cap)
    return {
        "model": provider.model,
        "messages": messages,
        "temperature": temperature,
        provider.token_field: budget,
        **provider.extra_body,
    }


def _add_usage(total: dict | None, part: dict) -> dict:
    """Sum the cost of a retried call into the result we return, so retries are billed too."""
    if total is None:
        return part
    for key in ("input_tokens", "cache_hit_tokens", "output_tokens", "total_tokens", "input_cost", "output_cost", "total_cost"):
        part[key] = part.get(key, 0) + total.get(key, 0)
    return part


# --------------------------------------------------------------------------- text
async def complete_text(
    provider: Provider,
    messages: list[dict],
    *,
    temperature: float,
    max_output: int,
    is_complete,
) -> dict:
    """Plain-text completion. `is_complete(content, finish_reason)` spots a cut-off answer, which is
    retried once on this provider."""
    spent = None
    for _ in range(2):
        data = await _post(provider, _body(provider, messages, temperature, max_output))
        choice = (data.get("choices") or [{}])[0]
        content = (choice.get("message") or {}).get("content") or ""
        result = _add_usage(spent, _usage_and_cost(provider, data))
        if is_complete(content, choice.get("finish_reason")):
            return {**result, "content": content}
        spent = result
    raise ProviderError(f"{provider.name}: AI generation was cut off twice")


# --------------------------------------------------------------------------- structured
def _tool(spec: OutputSpec, strict: bool) -> dict:
    fn: dict[str, Any] = {
        "name": spec.tool_name,
        "description": spec.description,
        "parameters": strict_json_schema(spec.model),
    }
    if strict:
        fn["strict"] = True
    return {"type": "function", "function": fn}


def _arguments(data: dict, spec: OutputSpec) -> Any:
    """The JSON the model produced: the forced tool call's arguments, or (JSON mode / a model
    that answered in text) the message content."""
    message = ((data.get("choices") or [{}])[0].get("message")) or {}
    for call in message.get("tool_calls") or []:
        fn = call.get("function") or {}
        if fn.get("name") == spec.tool_name:
            args = fn.get("arguments")
            return json.loads(args) if isinstance(args, str) else args
    content = (message.get("content") or "").strip()
    if content.startswith("```"):
        content = content.strip("`").removeprefix("json").strip()
    return json.loads(content) if content else None


async def complete_structured(
    provider: Provider,
    messages: list[dict],
    spec: OutputSpec,
    *,
    temperature: float,
    max_output: int,
    accept_unvalidated: bool = False,
) -> dict:
    """Structured completion via a forced tool call; returns the validated object as JSON text in
    `content`. One retry on an invalid reply. With `accept_unvalidated` (the last provider in line),
    a JSON object that still fails validation is returned as-is rather than failing the request,
    which is what the app did before schemas existed."""
    tool_body = {
        **_body(provider, messages, temperature, max_output),
        "tools": [_tool(spec, provider.strict_tools)],
        "tool_choice": {"type": "function", "function": {"name": spec.tool_name}},
        "parallel_tool_calls": False,
    }
    json_mode = False
    spent = None
    last_obj: Any = None
    last_err: Exception | None = None
    for _ in range(2):
        body = tool_body
        if json_mode:
            schema_hint = json.dumps(strict_json_schema(spec.model))
            hinted = [dict(m) for m in messages]
            hinted[0]["content"] += f"\n\nRespond with one JSON object that matches this JSON Schema:\n{schema_hint}"
            body = {**_body(provider, hinted, temperature, max_output), "response_format": {"type": "json_object"}}
        try:
            data = await _post(provider, body)
        except ProviderError as e:
            # A provider without (forced) tool support answers 400/422: fall back to JSON mode once.
            if not json_mode and not provider.strict_tools and (" error 400" in str(e) or " error 422" in str(e)):
                logger.warning("%s refused the tool call, using JSON mode: %s", provider.name, e)
                json_mode = True
                continue
            raise
        spent = _add_usage(spent, _usage_and_cost(provider, data))
        try:
            obj = _arguments(data, spec)
            last_obj = obj
            validated = spec.model.model_validate(obj)
            return {**spent, "content": json.dumps(validated.model_dump(mode="json"), ensure_ascii=False)}
        except (json.JSONDecodeError, ValidationError, TypeError, ValueError) as e:
            last_err = e
            logger.warning("%s returned an invalid %s reply: %s", provider.name, spec.tool_name, str(e)[:300])
    if accept_unvalidated and isinstance(last_obj, dict) and spent is not None:
        return {**spent, "content": json.dumps(last_obj, ensure_ascii=False)}
    raise ProviderError(f"{provider.name}: structured reply did not match the schema ({str(last_err)[:200]})")
