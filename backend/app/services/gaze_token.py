"""Token ngắn hạn cho gaze service (HMAC-SHA256, stateless).

Backend ký token sau khi đã kiểm tra quyền (đăng nhập + enrollment + khoá
không lưu trữ). Gaze service verify bằng cùng `GAZE_TOKEN_SECRET` nên không
phải gọi lại backend trên mỗi request/frame.

Định dạng: `v1.<payload_b64url>.<sig_b64url>` — payload JSON
`{"uid": <user_id>, "cid": <course_id>, "exp": <epoch giây>}`. Toàn bộ chuỗi
chỉ chứa ký tự hợp lệ của WebSocket subprotocol nên client gửi được token qua
`Sec-WebSocket-Protocol` thay vì query string (tránh lọt vào access log).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time

from app.core.config import settings

TOKEN_VERSION = "v1"


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def sign_payload(payload: str, secret: str) -> str:
    digest = hmac.new(secret.encode("utf-8"), payload.encode("ascii"), hashlib.sha256)
    return _b64(digest.digest())


def issue_gaze_token(
    user_id: str, course_id: str, ttl_seconds: int | None = None
) -> tuple[str, int]:
    """Trả `(token, ttl)`; ttl mặc định theo `GAZE_TOKEN_TTL_SECONDS`."""
    secret = settings.gaze_token_secret
    if not secret:
        raise RuntimeError("GAZE_TOKEN_SECRET chưa cấu hình")
    ttl = settings.gaze_token_ttl_seconds if ttl_seconds is None else ttl_seconds
    payload = {
        "uid": str(user_id),
        "cid": str(course_id),
        "exp": int(time.time()) + int(ttl),
    }
    encoded = _b64(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    return f"{TOKEN_VERSION}.{encoded}.{sign_payload(encoded, secret)}", int(ttl)
