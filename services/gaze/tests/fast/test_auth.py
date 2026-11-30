"""Bắt buộc token backend ký cho mọi endpoint `/gaze/*` (HTTP + WS)."""

from __future__ import annotations

import pytest
from starlette.websockets import WebSocketDisconnect

from tests.conftest import frame, make_token

pytestmark = pytest.mark.fast

POINTS = [{"id": "p00", "x": 0.1, "y": 0.2}]


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_http_requires_token(raw_client):
    assert raw_client.post("/session", json={"points": POINTS}).status_code == 401
    assert raw_client.get("/session/any").status_code == 401
    assert raw_client.delete("/session/any").status_code == 401
    response = raw_client.post(
        "/session/any/calibrate",
        files={"image": ("face.jpg", b"p00", "image/jpeg")},
        data={"point_id": "p00"},
    )
    assert response.status_code == 401
    assert raw_client.post("/session/any/train").status_code == 401


def test_http_rejects_bad_signature(raw_client):
    token = make_token()
    tampered = token[:-4] + ("AAAA" if not token.endswith("AAAA") else "BBBB")
    response = raw_client.post(
        "/session", json={"points": POINTS}, headers=_bearer(tampered)
    )
    assert response.status_code == 401


def test_http_rejects_expired_token(raw_client):
    response = raw_client.post(
        "/session", json={"points": POINTS}, headers=_bearer(make_token(ttl=-1))
    )
    assert response.status_code == 401


def test_http_rejects_malformed_token(raw_client):
    response = raw_client.post(
        "/session", json={"points": POINTS}, headers=_bearer("not-a-token")
    )
    assert response.status_code == 401


def test_session_belongs_to_token_uid(client, raw_client):
    created = client.post("/session", json={"points": POINTS})
    assert created.status_code == 200, created.text
    sid = created.json()["session_id"]

    other = raw_client.get(f"/session/{sid}", headers=_bearer(make_token(uid="user-2")))
    assert other.status_code == 403
    assert client.get(f"/session/{sid}").status_code == 200


def test_second_session_conflicts_only_while_streaming(client):
    sid = _trained(client)
    # Phiên cũ đang có WS stream frame -> tab khác mở phiên mới nhận 409.
    with client.websocket_connect(f"/session/{sid}/stream"):
        second = client.post("/session", json={"points": POINTS})
        assert second.status_code == 409
        assert second.json()["detail"] == "gaze_session_active"

    # WS đã đóng: phiên cũ không còn stream nên bị thay thế, không khoá user.
    third = client.post("/session", json={"points": POINTS})
    assert third.status_code == 200, third.text


def test_stale_session_is_replaced(client):
    """Phiên bỏ hoang (tab đóng/crash, không có WS) không được giữ slot."""
    first = client.post("/session", json={"points": POINTS})
    assert first.status_code == 200, first.text

    second = client.post("/session", json={"points": POINTS})
    assert second.status_code == 200, second.text
    assert client.get(f"/session/{first.json()['session_id']}").status_code == 404


def _trained(client) -> str:
    sid = client.post("/session", json={"points": POINTS}).json()["session_id"]
    response = client.post(
        f"/session/{sid}/calibrate",
        files={"image": ("face.jpg", b"p00", "image/jpeg")},
        data={"point_id": "p00"},
    )
    assert response.status_code == 200
    assert client.post(f"/session/{sid}/train").status_code == 200
    return sid


@pytest.mark.parametrize("subprotocols", [None, ["bad-token"]])
def test_ws_requires_valid_token(raw_client, client, subprotocols):
    sid = _trained(client)
    with raw_client.websocket_connect(
        f"/session/{sid}/stream", subprotocols=subprotocols
    ) as ws:
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
    assert exc.value.code == 1008


def test_ws_rejects_other_user(raw_client, client):
    sid = _trained(client)
    with raw_client.websocket_connect(
        f"/session/{sid}/stream", subprotocols=[make_token(uid="user-2")]
    ) as ws:
        with pytest.raises(WebSocketDisconnect) as exc:
            ws.receive_json()
    assert exc.value.code == 1008


def test_ws_accepts_matching_token(client):
    sid = _trained(client)
    with client.websocket_connect(f"/session/{sid}/stream") as ws:
        ws.send_bytes(frame({"v": 2, "frameId": "auth-ok"}, b"p00"))
        data = ws.receive_json()
    assert data["ok"] is True
    assert data["frameId"] == "auth-ok"
