"""Token ngắn hạn cho gaze service: chỉ học viên đã enroll mới xin được."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json

import pytest

from app.core.config import settings
from tests.conftest import create_course, create_user, execute, login

pytestmark = pytest.mark.fast


def _decode(token: str) -> dict:
    version, payload, signature = token.split(".")
    assert version == "v1"
    expected = (
        base64.urlsafe_b64encode(
            hmac.new(
                settings.gaze_token_secret.encode(),
                payload.encode("ascii"),
                hashlib.sha256,
            ).digest()
        )
        .rstrip(b"=")
        .decode()
    )
    assert hmac.compare_digest(expected, signature)
    raw = base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))
    return json.loads(raw)


async def test_student_gets_token_for_enrolled_published_course(client):
    teacher = await create_user(role="teacher")
    student = await create_user(role="student")
    ids = await create_course(
        teacher_id=teacher["id"], student_id=student["id"], status="published"
    )
    await login(client, student["email"])

    response = await client.post(f"/api/courses/{ids['course_id']}/gaze-token")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["expiresIn"] == settings.gaze_token_ttl_seconds

    claims = _decode(body["token"])
    assert claims["uid"] == student["id"]
    assert claims["cid"] == ids["course_id"]
    assert claims["exp"] > 0


async def test_requires_login(client_factory):
    teacher = await create_user(role="teacher")
    student = await create_user(role="student")
    ids = await create_course(
        teacher_id=teacher["id"], student_id=student["id"], status="published"
    )
    anonymous = await client_factory()
    response = await anonymous.post(f"/api/courses/{ids['course_id']}/gaze-token")
    assert response.status_code == 401


async def test_teacher_is_rejected(client):
    teacher = await create_user(role="teacher")
    ids = await create_course(teacher_id=teacher["id"], status="published")
    await login(client, teacher["email"])

    response = await client.post(f"/api/courses/{ids['course_id']}/gaze-token")
    assert response.status_code == 403
    assert response.json()["detail"] == ("Không có quyền")


async def test_student_not_enrolled_is_rejected(client):
    teacher = await create_user(role="teacher")
    student = await create_user(role="student")
    ids = await create_course(teacher_id=teacher["id"], status="published")
    await login(client, student["email"])

    response = await client.post(f"/api/courses/{ids['course_id']}/gaze-token")
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "not_enrolled"


async def test_dropped_enrollment_is_rejected(client):
    teacher = await create_user(role="teacher")
    student = await create_user(role="student")
    ids = await create_course(
        teacher_id=teacher["id"], student_id=student["id"], status="published"
    )
    await execute(
        "UPDATE enrollments SET status = 'dropped' WHERE id = :id",
        {"id": ids["enrollment_id"]},
    )
    await login(client, student["email"])

    response = await client.post(f"/api/courses/{ids['course_id']}/gaze-token")
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "not_enrolled"


async def test_archived_course_is_rejected(client):
    teacher = await create_user(role="teacher")
    student = await create_user(role="student")
    ids = await create_course(
        teacher_id=teacher["id"], student_id=student["id"], status="archived"
    )
    await login(client, student["email"])

    response = await client.post(f"/api/courses/{ids['course_id']}/gaze-token")
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "course_archived"
