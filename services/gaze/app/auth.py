"""Xác thực token ngắn hạn do backend ký cho mọi endpoint `/gaze/*`.

Token là HMAC-SHA256 stateless (xem `backend/app/services/gaze_token.py`), nên
gaze service verify offline: không gọi DB, không gọi backend, không thêm độ
trễ vào đường frame.

HTTP dùng header `Authorization: Bearer <token>`; WebSocket không đặt được
header tuỳ ý nên client gửi token qua `Sec-WebSocket-Protocol` (token chỉ gồm
ký tự hợp lệ của subprotocol) và server echo lại khi accept.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from typing import Annotated

from fastapi import Header, HTTPException, WebSocket

from app.settings import Settings

TOKEN_VERSION = "v1"

settings = Settings.from_env()


class GazeTokenError(ValueError):
    """Token thiếu/sai/hết hạn."""


def _b64decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _sign(payload: str, secret: str) -> str:
    digest = hmac.new(secret.encode("utf-8"), payload.encode("ascii"), hashlib.sha256)
    return base64.urlsafe_b64encode(digest.digest()).rstrip(b"=").decode("ascii")


def verify_token(token: str) -> dict:
    """Trả claims `{uid, cid, exp}` hoặc raise `GazeTokenError`."""
    secret = settings.gaze_token_secret
    if not secret:
        raise GazeTokenError("missing_secret")
    parts = token.split(".")
    if len(parts) != 3 or parts[0] != TOKEN_VERSION:
        raise GazeTokenError("bad_format")
    payload, signature = parts[1], parts[2]
    if not hmac.compare_digest(_sign(payload, secret), signature):
        raise GazeTokenError("bad_signature")
    try:
        claims = json.loads(_b64decode(payload))
    except (ValueError, TypeError) as exc:
        raise GazeTokenError("bad_payload") from exc
    if not isinstance(claims, dict):
        raise GazeTokenError("bad_payload")
    if int(claims.get("exp", 0)) <= int(time.time()):
        raise GazeTokenError("expired")
    if not claims.get("uid") or not claims.get("cid"):
        raise GazeTokenError("bad_payload")
    return claims


def _bearer(authorization: str | None) -> str:
    if not authorization:
        raise GazeTokenError("missing")
    scheme, _, value = authorization.partition(" ")
    if scheme.lower() != "bearer" or not value.strip():
        raise GazeTokenError("missing")
    return value.strip()


def require_token(
    authorization: Annotated[str | None, Header()] = None,
) -> tuple[str, dict]:
    """Dependency HTTP: `(token, claims)` hoặc 401."""
    try:
        token = _bearer(authorization)
        return token, verify_token(token)
    except GazeTokenError as exc:
        raise HTTPException(
            401, "unauthorized", headers={"WWW-Authenticate": "Bearer"}
        ) from exc


def ws_token(ws: WebSocket) -> str | None:
    """Lấy token từ `Sec-WebSocket-Protocol` (client gửi 1 subprotocol)."""
    raw = ws.headers.get("sec-websocket-protocol") or ""
    for part in raw.split(","):
        candidate = part.strip()
        if candidate:
            return candidate
    return None
