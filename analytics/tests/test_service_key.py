import asyncio

import pytest

from service_key import ServiceKey


async def reached(scope, receive, send):
    await send({"type": "http.response.start", "status": 200, "headers": []})


def ask(path, headers=(), key="secret", kind="http"):
    sent = []

    async def send(message):
        sent.append(message)
    asyncio.run(ServiceKey(reached, key)({"type": kind, "path": path, "headers": [(k.encode(), v.encode()) for k, v in headers]}, None, send))
    return sent[0].get("status") or sent[0]["code"]


@pytest.mark.parametrize("path", ["/plays/NIFTY", "/emergency-squareoff/ALL", "/docs", "/openapi.json", "//health"])
def test_nothing_is_answered_without_the_key(path):
    assert ask(path) == 401
    assert ask(path, [("x-pie-key", "wrong")]) == 401
    assert ask(path, [("x-pie-key", "secret")]) == 200


def test_a_web_page_is_refused_even_with_the_key():
    assert ask("/plays/NIFTY", [("origin", "https://any.example"), ("x-pie-key", "secret")]) == 403
    assert ask("/health", [("origin", "https://any.example")]) == 403


def test_health_needs_no_key_and_a_missing_key_opens_nothing():
    assert ask("/health") == 200
    assert ask("/plays/NIFTY", [("x-pie-key", "")], key="") == 503


def test_a_socket_is_closed():
    assert ask("/ws/positions", kind="websocket") == 1008
    assert ask("/ws/positions", [("x-pie-key", "secret")], kind="websocket") == 200


def test_the_service_uses_it_and_allows_no_other_website():
    source = open(__file__.replace("tests/test_service_key.py", "app.py").replace("tests\\test_service_key.py", "app.py"), encoding="utf-8").read()
    assert "app.add_middleware(ServiceKey)" in source and "CORSMiddleware" not in source
