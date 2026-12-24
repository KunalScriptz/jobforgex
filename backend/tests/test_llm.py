"""AI provider layer (services/llm.py + ai.call_ai): provider order and fallback, forced strict tool
calls for structured prompts, validation, and the strict-schema subset. No network: `_post` is faked."""
import json

import pytest

from app.config import settings
from app.services import ai as ai_service
from app.services import ai_schemas, llm


@pytest.fixture
def keys(monkeypatch):
    monkeypatch.setattr(settings, "CEREBRAS_API_KEY", "csk-test")
    monkeypatch.setattr(settings, "DEEPSEEK_API_KEY", "sk-test")
    monkeypatch.setattr(settings, "AI_PROVIDER_ORDER", "cerebras,deepseek")


class FakePost:
    """Replays scripted replies per provider and records every request body."""

    def __init__(self, script):
        self.script = {k: list(v) for k, v in script.items()}
        self.calls = []

    async def __call__(self, provider, body):
        self.calls.append((provider.name, body))
        step = self.script[provider.name].pop(0)
        if isinstance(step, Exception):
            raise step
        return step


def tool_reply(name, args, usage=(100, 50)):
    return {
        "choices": [{"finish_reason": "tool_calls", "message": {"content": None, "tool_calls": [
            {"id": "c1", "type": "function", "function": {"name": name, "arguments": args if isinstance(args, str) else json.dumps(args)}}
        ]}}],
        "usage": {"prompt_tokens": usage[0], "completion_tokens": usage[1]},
    }


def text_reply(content, finish="stop"):
    return {"choices": [{"finish_reason": finish, "message": {"content": content}}], "usage": {"prompt_tokens": 10, "completion_tokens": 5}}


SCORES = {"scores": [{"id": "a", "score": 140, "reason": "great"}]}


def test_order_skips_providers_without_key(monkeypatch, keys):
    assert [p.name for p in llm.configured_providers()] == ["cerebras", "deepseek"]
    monkeypatch.setattr(settings, "AI_PROVIDER_ORDER", "deepseek,cerebras")
    assert [p.name for p in llm.configured_providers()] == ["deepseek", "cerebras"]
    monkeypatch.setattr(settings, "CEREBRAS_API_KEY", "")
    assert [p.name for p in llm.configured_providers()] == ["deepseek"]
    monkeypatch.setattr(settings, "DEEPSEEK_API_KEY", " ")
    assert llm.configured_providers() == [] and not llm.any_provider_configured()


@pytest.mark.asyncio
async def test_no_provider_configured(monkeypatch):
    monkeypatch.setattr(settings, "CEREBRAS_API_KEY", "")
    monkeypatch.setattr(settings, "DEEPSEEK_API_KEY", "")
    with pytest.raises(RuntimeError, match="not configured"):
        await ai_service.call_ai(prompt_name="thank_you", vars={})


@pytest.mark.asyncio
async def test_structured_prompt_is_a_forced_strict_tool_call_on_cerebras(monkeypatch, keys):
    fake = FakePost({"cerebras": [tool_reply("submit_fit_scores", SCORES)]})
    monkeypatch.setattr(llm, "_post", fake)
    res = await ai_service.call_ai(prompt_name="discovery_fit", vars={"postings": "x"})

    assert res["provider"] == "cerebras" and res["model_name"] == settings.CEREBRAS_MODEL
    assert json.loads(res["content"]) == {"scores": [{"id": "a", "score": 100, "reason": "great"}]}  # clamped
    _, body = fake.calls[0]
    tool = body["tools"][0]["function"]
    assert tool["name"] == "submit_fit_scores" and tool["strict"] is True
    assert body["tool_choice"] == {"type": "function", "function": {"name": "submit_fit_scores"}}
    assert body["parallel_tool_calls"] is False
    assert body["reasoning_effort"] == settings.CEREBRAS_REASONING_EFFORT
    assert "max_completion_tokens" in body and "max_tokens" not in body
    assert body["max_completion_tokens"] <= settings.CEREBRAS_MAX_COMPLETION_TOKENS
    assert "response_format" not in body
    assert "JSON" not in body["messages"][0]["content"]  # the shape comes from the schema, not the prompt
    assert res["total_cost"] == pytest.approx((100 * 0.35 + 50 * 0.75) / 1_000_000)


@pytest.mark.asyncio
async def test_falls_back_to_deepseek_when_cerebras_fails(monkeypatch, keys):
    fake = FakePost({
        "cerebras": [llm.ProviderError("cerebras error 402: payment required")],
        "deepseek": [tool_reply("submit_fit_scores", SCORES)],
    })
    monkeypatch.setattr(llm, "_post", fake)
    res = await ai_service.call_ai(prompt_name="discovery_fit", vars={})
    assert res["provider"] == "deepseek" and res["model_name"] == settings.DEEPSEEK_MODEL
    _, body = fake.calls[1]
    assert "strict" not in body["tools"][0]["function"]  # DeepSeek's strict mode needs its beta endpoint
    assert "max_tokens" in body and "reasoning_effort" not in body


@pytest.mark.asyncio
async def test_invalid_structured_reply_retries_then_falls_back(monkeypatch, keys):
    bad = tool_reply("submit_fit_scores", "{not json")
    fake = FakePost({"cerebras": [bad, bad], "deepseek": [tool_reply("submit_fit_scores", SCORES)]})
    monkeypatch.setattr(llm, "_post", fake)
    res = await ai_service.call_ai(prompt_name="discovery_fit", vars={})
    assert [c[0] for c in fake.calls] == ["cerebras", "cerebras", "deepseek"]
    assert res["provider"] == "deepseek"


@pytest.mark.asyncio
async def test_last_provider_returns_unvalidated_object_rather_than_failing(monkeypatch, keys):
    monkeypatch.setattr(settings, "CEREBRAS_API_KEY", "")
    off_schema = tool_reply("submit_fit_scores", {"scores": "not a list"})
    monkeypatch.setattr(llm, "_post", FakePost({"deepseek": [off_schema, off_schema]}))
    res = await ai_service.call_ai(prompt_name="discovery_fit", vars={})
    assert json.loads(res["content"]) == {"scores": "not a list"}
    assert res["output_tokens"] == 100  # both attempts are billed


@pytest.mark.asyncio
async def test_deepseek_refusing_tools_gets_json_mode(monkeypatch, keys):
    monkeypatch.setattr(settings, "CEREBRAS_API_KEY", "")
    fake = FakePost({"deepseek": [
        llm.ProviderError("deepseek error 400: tool_choice not supported"),
        text_reply(json.dumps(SCORES)),
    ]})
    monkeypatch.setattr(llm, "_post", fake)
    res = await ai_service.call_ai(prompt_name="discovery_fit", vars={})
    _, body = fake.calls[1]
    assert body["response_format"] == {"type": "json_object"} and "tools" not in body
    assert "JSON Schema" in body["messages"][0]["content"]
    assert json.loads(res["content"])["scores"][0]["score"] == 100


@pytest.mark.asyncio
async def test_text_prompt_cut_off_twice_moves_to_backup(monkeypatch, keys):
    cut = text_reply("half an email", finish="length")
    fake = FakePost({"cerebras": [cut, cut], "deepseek": [text_reply("Dear team, thank you.")]})
    monkeypatch.setattr(llm, "_post", fake)
    res = await ai_service.call_ai(prompt_name="thank_you", vars={})
    assert res["content"] == "Dear team, thank you." and res["provider"] == "deepseek"
    assert "tools" not in fake.calls[0][1]


@pytest.mark.asyncio
async def test_all_providers_failing_reports_each(monkeypatch, keys):
    fake = FakePost({
        "cerebras": [llm.ProviderError("cerebras error 429: rate limited")],
        "deepseek": [llm.ProviderError("deepseek error 402: Insufficient Balance")],
    })
    monkeypatch.setattr(llm, "_post", fake)
    with pytest.raises(RuntimeError) as e:
        await ai_service.call_ai(prompt_name="thank_you", vars={})
    assert "cerebras" in str(e.value) and "deepseek" in str(e.value)
    assert ai_service.classify_ai_error(llm.ProviderError("deepseek error 402: Insufficient Balance")) == "out_of_credit"


@pytest.mark.asyncio
async def test_resume_chat_reply_shape(monkeypatch, keys):
    reply = {"answer": "I removed it.", "updated": "\\documentclass{article}" + "x" * 200}
    monkeypatch.setattr(llm, "_post", FakePost({"cerebras": [tool_reply("reply", reply)]}))
    res = await ai_service.call_ai(prompt_name="resume_chat", vars={"jd": "", "question": "remove"})
    from app.routers.ai import _parse_resume_chat

    answer, updated = _parse_resume_chat(res["content"])
    assert answer == "I removed it." and updated.startswith("\\documentclass")
    monkeypatch.setattr(llm, "_post", FakePost({"cerebras": [tool_reply("reply", {"answer": "Python.", "updated": None})]}))
    res = await ai_service.call_ai(prompt_name="resume_chat", vars={"jd": "", "question": "skills?"})
    assert _parse_resume_chat(res["content"]) == ("Python.", None)


UNSUPPORTED = {"$ref", "$defs", "minItems", "maxItems", "minLength", "maxLength", "pattern", "format", "oneOf", "allOf", "not"}


@pytest.mark.parametrize("prompt_name", sorted(ai_schemas.OUTPUTS))
def test_output_schemas_fit_the_strict_subset(prompt_name):
    spec = ai_schemas.OUTPUTS[prompt_name]
    schema = ai_schemas.strict_json_schema(spec.model)
    assert schema["type"] == "object"
    counted = 0

    def walk(node, depth=0):
        nonlocal counted
        assert depth <= 10
        if isinstance(node, dict):
            assert not (UNSUPPORTED & set(node)), (prompt_name, UNSUPPORTED & set(node))
            if node.get("type") == "object":
                assert node["additionalProperties"] is False
                assert sorted(node["required"]) == sorted(node["properties"])
                counted += sum(len(k) for k in node["properties"])
                for v in node["properties"].values():
                    walk(v, depth + 1)
            if node.get("type") == "array":
                assert isinstance(node["items"], dict)
                walk(node["items"], depth + 1)
            for v in node.get("anyOf", []):
                walk(v, depth + 1)
            counted += sum(len(str(e)) for e in node.get("enum", []))

    walk(schema)
    assert counted < 5000
    # The prompt file exists, and no longer spells out a JSON skeleton or a response_format.
    prompt = ai_service.load_prompt(prompt_name)
    assert "response_format" not in prompt
    assert "ONLY valid JSON" not in prompt["system"] + prompt["user_template"]
