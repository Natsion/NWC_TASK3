import json

import httpx
import openai
import pytest

from backend import assistance

LOCAL = "Local rule explanation."
NOTE = "Verify the property address with the county before making a decision."


@pytest.fixture(autouse=True)
def provider(monkeypatch):
    """Run the SDK's structured parsing against a local, in-memory transport."""
    assistance._generate.cache_clear()
    monkeypatch.setenv("OPENAI_API_KEY", "placeholder")
    monkeypatch.delenv("OPENAI_MODEL", raising=False)
    requests, replies = [], []

    def handler(request):
        requests.append(json.loads(request.content))
        reply = replies.pop(0) if replies else {"text": NOTE}
        if isinstance(reply, Exception):
            raise reply
        return httpx.Response(
            200,
            json={
                "id": "resp_test",
                "object": "response",
                "status": "completed",
                "model": "gpt-4.1-mini",
                "created_at": 1,
                "output": [
                    {
                        "type": "message",
                        "id": "msg_test",
                        "role": "assistant",
                        "status": "completed",
                        "content": [
                            {"type": "output_text", "text": json.dumps(reply), "annotations": []}
                        ],
                    }
                ],
            },
        )

    sdk = openai.OpenAI

    def offline_client(**kwargs):
        assert kwargs["timeout"] == 8
        assert kwargs["max_retries"] == 0
        return sdk(http_client=httpx.Client(transport=httpx.MockTransport(handler)), **kwargs)

    monkeypatch.setattr(openai, "OpenAI", offline_client)
    yield requests, replies
    assistance._generate.cache_clear()


def test_no_key_uses_only_rules(provider, monkeypatch):
    requests, _ = provider
    monkeypatch.delenv("OPENAI_API_KEY")
    assert not assistance.enabled()
    assert assistance.explain("import", {}, LOCAL) == {"ai": False, "text": LOCAL}
    monkeypatch.setenv("OPENAI_API_KEY", "  ")
    assert not assistance.enabled()
    assert not requests


def test_structured_explanations_cached_by_kind_evidence_and_model(provider, monkeypatch):
    requests, _ = provider
    assert assistance.enabled()
    for kind in ("review", "duplicate", "import"):
        result = assistance.explain(kind, {"type": "location", "agreement": True}, LOCAL)
        assert result == {"ai": True, "text": NOTE}
        assert assistance.explain(kind, {"agreement": True, "type": "location"}, LOCAL) == result
    assert len(requests) == 3
    assert len({r["instructions"] for r in requests}) == 3
    assert requests[0]["store"] is False
    assert requests[0]["text"]["format"]["type"] == "json_schema"
    assert json.loads(requests[0]["input"]) == {"agreement": True, "type": "location"}
    assert LOCAL not in str(requests)
    monkeypatch.setenv("OPENAI_MODEL", "other-model")
    assistance.explain("review", {"agreement": True, "type": "location"}, LOCAL)
    assert requests[3]["model"] == "other-model"
    assistance.explain("review", {"agreement": False, "type": "location"}, LOCAL)
    assert len(requests) == 5


@pytest.mark.parametrize(
    "reply",
    [
        {"text": "Review 321 records."},
        {"text": "Review twelve records."},
        {"text": " "},
        {"text": "Merge immediately."},
        {"text": "These records are duplicates."},
        {"text": "x" * 501},
        {"text": NOTE, "action": "merge"},
        {"wrong": NOTE},
        httpx.ReadTimeout("sensitive provider message"),
    ],
)
def test_invalid_response_or_failure_falls_back_without_caching(provider, reply):
    requests, replies = provider
    replies.append(reply)
    result = assistance.explain("duplicate", {}, LOCAL)
    assert result["ai"] is False and result["text"] == LOCAL
    assert "sensitive" not in str(result)
    assert assistance.explain("duplicate", {}, LOCAL)["ai"] is True
    assert len(requests) == 2
