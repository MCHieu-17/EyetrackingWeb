"""Thiết lập giới hạn thời gian tối thiểu phải ở lại mỗi slide (cờ cấp khóa)."""

from __future__ import annotations

import pytest

from tests.conftest import create_course, create_user, login

pytestmark = pytest.mark.fast


async def test_slide_dwell_defaults_and_partial_update(client):
    teacher = await create_user(role="teacher", email="t-dwell@example.com")
    await login(client, teacher["email"])

    created = await client.post("/teacher/courses", json={"title": "Khóa dwell"})
    assert created.status_code == 201, created.text
    body = created.json()
    # Mặc định tắt để không đổi hành vi các khóa hiện có.
    assert body["slideMinDwellEnabled"] is False
    assert body["slideMinDwellSeconds"] == 15
    assert body["slideMinDwellScope"] == "forward"

    course_id = body["id"]
    enabled = await client.patch(
        f"/teacher/courses/{course_id}/slide-dwell",
        json={
            "slideMinDwellEnabled": True,
            "slideMinDwellSeconds": 45,
            "slideMinDwellScope": "both",
        },
    )
    assert enabled.status_code == 200, enabled.text
    assert enabled.json() == {
        "ok": True,
        "slideMinDwellEnabled": True,
        "slideMinDwellSeconds": 45,
        "slideMinDwellScope": "both",
    }

    # Gửi trường nào ghi trường đó: chỉ đổi số giây, công tắc và hướng giữ nguyên.
    seconds_only = await client.patch(
        f"/teacher/courses/{course_id}/slide-dwell",
        json={"slideMinDwellSeconds": 7},
    )
    assert seconds_only.status_code == 200, seconds_only.text
    assert seconds_only.json()["slideMinDwellEnabled"] is True
    assert seconds_only.json()["slideMinDwellSeconds"] == 7
    assert seconds_only.json()["slideMinDwellScope"] == "both"

    listed = await client.get("/teacher/courses")
    assert listed.status_code == 200
    row = next(c for c in listed.json() if c["id"] == course_id)
    assert row["slideMinDwellEnabled"] is True
    assert row["slideMinDwellSeconds"] == 7
    assert row["slideMinDwellScope"] == "both"


@pytest.mark.parametrize(
    "payload",
    [
        {"slideMinDwellSeconds": 0},
        {"slideMinDwellSeconds": 601},
        {"slideMinDwellScope": "sideways"},
        {},
    ],
)
async def test_slide_dwell_rejects_invalid_payload(client, payload):
    teacher = await create_user(role="teacher", email="t-dwell-bad@example.com")
    ids = await create_course(teacher_id=teacher["id"])
    await login(client, teacher["email"])

    response = await client.patch(
        f"/teacher/courses/{ids['course_id']}/slide-dwell", json=payload
    )
    assert response.status_code == 422, response.text


async def test_slide_dwell_permissions(client_factory):
    owner = await create_user(role="teacher", email="t-dwell-owner@example.com")
    other = await create_user(role="teacher", email="t-dwell-other@example.com")
    ids = await create_course(teacher_id=owner["id"])

    other_client = await client_factory()
    await login(other_client, other["email"])
    assert (
        await other_client.patch(
            f"/teacher/courses/{ids['course_id']}/slide-dwell",
            json={"slideMinDwellEnabled": True},
        )
    ).status_code == 403


async def test_slide_dwell_outline_refresh_bypasses_cache(client, client_factory):
    teacher = await create_user(role="teacher", email="t-dwell-outline@example.com")
    student = await create_user(email="s-dwell-outline@example.com")
    ids = await create_course(
        teacher_id=teacher["id"],
        student_id=student["id"],
        status="published",
    )

    student_client = await client_factory()
    await login(student_client, student["email"])
    outline = await student_client.get(f"/api/courses/{ids['course_id']}")
    assert outline.status_code == 200, outline.text
    assert outline.json()["slideMinDwellEnabled"] is False
    assert outline.json()["slideMinDwellSeconds"] == 15
    assert outline.json()["slideMinDwellScope"] == "forward"

    await login(client, teacher["email"])
    # Bật thiết lập phải bump updated_at -> cache outline 60s cũ bị bỏ qua.
    toggled = await client.patch(
        f"/teacher/courses/{ids['course_id']}/slide-dwell",
        json={
            "slideMinDwellEnabled": True,
            "slideMinDwellSeconds": 30,
            "slideMinDwellScope": "backward",
        },
    )
    assert toggled.status_code == 200, toggled.text

    refreshed = await student_client.get(f"/api/courses/{ids['course_id']}")
    assert refreshed.status_code == 200
    assert refreshed.json()["slideMinDwellEnabled"] is True
    assert refreshed.json()["slideMinDwellSeconds"] == 30
    assert refreshed.json()["slideMinDwellScope"] == "backward"
