"""Fixture gaze: runtime thật + CPU/GPU stage giả, không cần model/GPU."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import struct
import time
from collections.abc import Iterator
from dataclasses import dataclass

import pytest
from fastapi.testclient import TestClient

from app import auth as gaze_auth
from app.api import session as session_api
from app.main import app
from app.services.errors import InvalidImage
from app.services.runtime import InferenceRuntime
from app.services.sessions import SessionManager
from app.settings import Settings

#: Bí mật test; gaze-test compose đặt cùng giá trị qua GAZE_TOKEN_SECRET.
GAZE_TOKEN_SECRET = "test-gaze-token-secret-0123456789"


@dataclass
class FakePrepared:
    payload: bytes


class FakeCpu:
    def prepare(self, data: bytes | memoryview):
        payload = bytes(data)
        if payload == b"bad":
            raise InvalidImage("bad image")
        if payload == b"noface":
            return None
        return FakePrepared(payload)

    def warmup(self):
        return None


class FakeGpu:
    device = "cpu"
    model_name = "fake-unigaze"
    precision = "fp32"
    gpu_name = None
    is_cuda = False

    def __init__(self, mapping: dict[bytes, tuple[float, float]] | None = None):
        self.mapping = mapping or {}

    def predict(self, prepared: FakePrepared) -> tuple[float, float]:
        return self.mapping.get(prepared.payload, (0.1, 0.2))

    def warmup(self):
        return None


def runtime_settings(**overrides) -> Settings:
    values = {
        "device": "cpu",
        "unigaze_model": "unigaze_b16_joint",
        "max_queue": 8,
        "frame_max_age_ms": 10_000,
        "inference_timeout_s": 5.0,
        "gaze_fps": 15,
        "min_samples": 1,
        "max_samples_per_point": 50,
        "gaze_token_secret": GAZE_TOKEN_SECRET,
    }
    values.update(overrides)
    return Settings(**values)


MAPPING = {
    b"p00": (0.0, 0.0),
    b"p10": (1.0, 0.0),
    b"p01": (0.0, 1.0),
    b"p11": (1.0, 1.0),
    b"mid": (0.5, 0.5),
}


def make_token(
    uid: str = "user-1", cid: str = "course-1", ttl: int = 900
) -> str:
    """Token HMAC giống backend ký (`v1.<payload>.<sig>`)."""
    payload = (
        base64.urlsafe_b64encode(
            json.dumps(
                {"uid": uid, "cid": cid, "exp": int(time.time()) + ttl},
                separators=(",", ":"),
            ).encode()
        )
        .rstrip(b"=")
        .decode()
    )
    sig = (
        base64.urlsafe_b64encode(
            hmac.new(
                GAZE_TOKEN_SECRET.encode(), payload.encode("ascii"), hashlib.sha256
            ).digest()
        )
        .rstrip(b"=")
        .decode()
    )
    return f"v1.{payload}.{sig}"


@pytest.fixture(autouse=True)
def gaze_token_settings(monkeypatch) -> None:
    """Mọi test dùng secret cố định, kể cả khi env không có GAZE_TOKEN_SECRET."""
    monkeypatch.setattr(
        gaze_auth, "settings", runtime_settings(gaze_token_secret=GAZE_TOKEN_SECRET)
    )


class AuthClient(TestClient):
    """TestClient tự gắn Bearer token (HTTP) và subprotocol token (WS)."""

    def __init__(self, *args, token: str, **kwargs) -> None:
        super().__init__(
            *args, headers={"Authorization": f"Bearer {token}"}, **kwargs
        )
        self.gaze_token = token

    def websocket_connect(self, url, *args, **kwargs):
        kwargs.setdefault("subprotocols", [self.gaze_token])
        return super().websocket_connect(url, *args, **kwargs)


@pytest.fixture
def gaze_runtime(monkeypatch) -> Iterator[InferenceRuntime]:
    runtime = InferenceRuntime(
        runtime_settings(),
        cpu_stage_factory=FakeCpu,
        gpu_stage_factory=lambda: FakeGpu(MAPPING),
    )
    runtime.start()
    monkeypatch.setattr(session_api, "runtime", runtime)
    monkeypatch.setattr(
        session_api, "sessions", SessionManager(session_api.settings)
    )
    try:
        yield runtime
    finally:
        runtime.close()


@pytest.fixture
def client(gaze_runtime) -> TestClient:
    # Không dùng context manager để tránh lifespan load model thật.
    # Token mặc định: uid "user-1" (xem make_token).
    return AuthClient(app, token=make_token())


@pytest.fixture
def raw_client(gaze_runtime) -> TestClient:
    """Client không token — dùng để test chặn truy cập."""
    return TestClient(app)


def frame(header: dict | None, jpeg: bytes = b"mid") -> bytes:
    if header is None:
        return jpeg
    raw = json.dumps(header).encode()
    return struct.pack(">I", len(raw)) + raw + jpeg


def wait_throttle(client: TestClient, sid: str, seconds: float = 0.08) -> None:
    time.sleep(seconds)
