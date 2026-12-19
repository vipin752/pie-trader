"""Only PIE Trader's own services may ask this one. No browser ever needs it, so every request with an Origin is refused."""
from __future__ import annotations

import hmac
import json
import os

OPEN = {"/", "/health"}   # say only that the service runs
HEADER = b"x-pie-key"


class ServiceKey:
    """The key is PIE_ANALYTICS_KEY, made by scripts/setup-keycloak.sh. Without one, nothing but `OPEN` answers."""

    def __init__(self, app, key: str | None = None):
        self.app = app
        self.key = (os.getenv("PIE_ANALYTICS_KEY", "") if key is None else key).strip().encode()

    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        refusal = None
        if b"origin" in headers:
            refusal = 403, "Browsers may not use this service."
        elif scope["path"] not in OPEN:
            if not self.key:
                refusal = 503, "PIE_ANALYTICS_KEY is not set. Start with: bash scripts/start.sh"
            elif not hmac.compare_digest(headers.get(HEADER, b""), self.key):
                refusal = 401, "The service key is missing or wrong."
        if refusal is None:
            return await self.app(scope, receive, send)
        if scope["type"] == "websocket":
            return await send({"type": "websocket.close", "code": 1008})
        status, why = refusal
        await send({"type": "http.response.start", "status": status, "headers": [(b"content-type", b"application/json")]})
        await send({"type": "http.response.body", "body": json.dumps({"detail": why}).encode()})
