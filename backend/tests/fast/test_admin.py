"""Khóa contract admin: phân công giáo viên (đồng chủ khóa) và quyền admin."""

from __future__ import annotations

import pytest

from app.db.session import SessionLocal
from app.models.auth import User
from app.models.course import Course
from app.services.access import course_access_cached
from tests.conftest import (
    create_course,
    create_lesson,
    create_media_asset,
    create_slide,
    create_user,
    execute,
    fetch_all,
    fetch_one,
    login,
)

pytestmark = pytest.mark.fast


async def _seed(client, *, title="Khóa phân công"):
    owner = await create_user(
        role="teacher", email=f"owner-{title}@example.com", full_name="Chủ Khóa"
    )
    ids = await create_course(teacher_id=owner["id"], title=title)
    admin = await create_user(role="admin", email=f"admin-{title}@example.com")
    await login(client, admin["email"])
    return admin, owner, ids


async def _ready_lesson(ids):
    asset_id = await create_media_asset(course_id=ids["course_id"])
    lesson_id = await create_lesson(
        module_id=ids["module_id"], pdf_asset_id=asset_id
    )
    await create_slide(lesson_id=lesson_id, index_status="ready")
    return lesson_id


async def test_admin_lists_courses_and_teachers(client):
    admin, owner, ids = await _seed(client, title="Danhsach")
    teacher_code = (
        await fetch_one(
            "SELECT teacher_code FROM teacher_profiles WHERE user_id = :id",
            {"id": owner["id"]},
        )
    )["teacher_code"]

    courses = await client.get("/admin/courses")
    assert courses.status_code == 200, courses.text
    item = next(c for c in courses.json() if c["id"] == ids["course_id"])
    assert item["title"] == "Danhsach"
    assert item["status"] == "draft"
    assert item["owner"]["id"] == owner["id"]
    assert item["owner"]["name"] == "Chủ Khóa"
    assert item["teacherCount"] == 0

    filtered = await client.get("/admin/courses", params={"q": "Danhsach"})
    assert filtered.status_code == 200
    assert [c["id"] for c in filtered.json()] == [ids["course_id"]]

    teachers = await client.get("/admin/teachers")
    assert teachers.status_code == 200, teachers.text
    found = next(t for t in teachers.json() if t["id"] == owner["id"])
    assert found["teacherCode"] == teacher_code

    by_code = await client.get("/admin/teachers", params={"q": teacher_code})
    assert [t["id"] for t in by_code.json()] == [owner["id"]]


async def test_admin_assign_teacher_contract(client):
    _admin, owner, ids = await _seed(client, title="Gan")
    teacher = await create_user(
        role="teacher", email="assign-target@example.com", full_name="GV Được Gán"
    )

    response = await client.post(
        f"/admin/courses/{ids['course_id']}/teachers",
        json={"teacherId": teacher["id"]},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["courseId"] == ids["course_id"]
    assert body["owner"]["id"] == owner["id"]
    assert [t["id"] for t in body["teachers"]] == [teacher["id"]]

    row = await fetch_one(
        "SELECT course_id FROM course_teachers "
        "WHERE course_id = :c AND teacher_id = :t",
        {"c": ids["course_id"], "t": teacher["id"]},
    )
    assert row is not None

    # Idempotent: gọi lại không nhân đôi row.
    again = await client.post(
        f"/admin/courses/{ids['course_id']}/teachers",
        json={"teacherId": teacher["id"]},
    )
    assert again.status_code == 200
    assert [t["id"] for t in again.json()["teachers"]] == [teacher["id"]]
    rows = await fetch_all(
        "SELECT teacher_id FROM course_teachers WHERE course_id = :c",
        {"c": ids["course_id"]},
    )
    assert len(rows) == 1

    detail = await client.get(f"/admin/courses/{ids['course_id']}/teachers")
    assert detail.status_code == 200
    assert [t["id"] for t in detail.json()["teachers"]] == [teacher["id"]]


async def test_admin_assign_validation(client):
    _admin, owner, ids = await _seed(client, title="Validate")
    student = await create_user(email="assign-student@example.com")

    owner_response = await client.post(
        f"/admin/courses/{ids['course_id']}/teachers",
        json={"teacherId": owner["id"]},
    )
    assert owner_response.status_code == 409

    student_response = await client.post(
        f"/admin/courses/{ids['course_id']}/teachers",
        json={"teacherId": student["id"]},
    )
    assert student_response.status_code == 400

    missing = await client.post(
        f"/admin/courses/{ids['course_id']}/teachers",
        json={"teacherId": "00000000-0000-0000-0000-000000000000"},
    )
    assert missing.status_code == 404

    missing_course = await client.post(
        "/admin/courses/00000000-0000-0000-0000-000000000000/teachers",
        json={"teacherId": owner["id"]},
    )
    assert missing_course.status_code == 404


async def test_admin_remove_teacher_contract(client):
    _admin, owner, ids = await _seed(client, title="Bo")
    teacher = await create_user(role="teacher", email="remove-target@example.com")
    await execute(
        "INSERT INTO course_teachers (course_id, teacher_id) VALUES (:c, :t)",
        {"c": ids["course_id"], "t": teacher["id"]},
    )

    response = await client.delete(
        f"/admin/courses/{ids['course_id']}/teachers/{teacher['id']}"
    )
    assert response.status_code == 200, response.text
    assert response.json()["teachers"] == []
    assert (
        await fetch_one(
            "SELECT teacher_id FROM course_teachers "
            "WHERE course_id = :c AND teacher_id = :t",
            {"c": ids["course_id"], "t": teacher["id"]},
        )
        is None
    )

    # Bỏ lần hai → 404, bỏ chủ khóa → 409.
    assert (
        await client.delete(
            f"/admin/courses/{ids['course_id']}/teachers/{teacher['id']}"
        )
    ).status_code == 404
    assert (
        await client.delete(
            f"/admin/courses/{ids['course_id']}/teachers/{owner['id']}"
        )
    ).status_code == 409


async def test_admin_endpoints_require_admin(client, client_factory):
    _admin, owner, ids = await _seed(client, title="Quyen")
    teacher_client = await client_factory()
    await login(teacher_client, owner["email"])

    assert (await teacher_client.get("/admin/courses")).status_code == 403
    assert (await teacher_client.get("/admin/teachers")).status_code == 403
    assert (
        await teacher_client.get(f"/admin/courses/{ids['course_id']}/teachers")
    ).status_code == 403
    assert (
        await teacher_client.post(
            f"/admin/courses/{ids['course_id']}/teachers",
            json={"teacherId": owner["id"]},
        )
    ).status_code == 403


async def test_assigned_teacher_manages_course_and_cache_invalidated(
    client, client_factory
):
    _admin, _owner, ids = await _seed(client, title="Dongchu")
    teacher = await create_user(role="teacher", email="co-owner@example.com")

    async def cached_allowed() -> bool:
        async with SessionLocal() as session:
            course = await session.get(Course, ids["course_id"])
            user = await session.get(User, teacher["id"])
            state = await course_access_cached(session, course, user)
            return state["allowed"]

    assigned_client = await client_factory()
    await login(assigned_client, teacher["email"])

    # Trước khi phân công: 403 và cache `allowed=false`.
    assert (
        await assigned_client.get(f"/teacher/courses/{ids['course_id']}")
    ).status_code == 403
    assert await cached_allowed() is False

    response = await client.post(
        f"/admin/courses/{ids['course_id']}/teachers",
        json={"teacherId": teacher["id"]},
    )
    assert response.status_code == 200

    # Cache quyền của giáo viên phải bị xoá ngay sau khi phân công.
    assert await cached_allowed() is True
    tree = await assigned_client.get(f"/teacher/courses/{ids['course_id']}")
    assert tree.status_code == 200

    patched = await assigned_client.patch(
        f"/teacher/courses/{ids['course_id']}", json={"title": "Đồng chủ đổi"}
    )
    assert patched.status_code == 200
    assert patched.json()["title"] == "Đồng chủ đổi"

    assert (
        await client.delete(
            f"/admin/courses/{ids['course_id']}/teachers/{teacher['id']}"
        )
    ).status_code == 200
    # Thu hồi quyền cũng phải có hiệu lực ngay.
    assert await cached_allowed() is False
    assert (
        await assigned_client.get(f"/teacher/courses/{ids['course_id']}")
    ).status_code == 403


async def test_assigned_teacher_can_publish_and_delete_course(
    client, client_factory
):
    _admin, owner, ids = await _seed(client, title="Xoa")
    await _ready_lesson(ids)
    teacher = await create_user(role="teacher", email="co-owner-delete@example.com")
    response = await client.post(
        f"/admin/courses/{ids['course_id']}/teachers",
        json={"teacherId": teacher["id"]},
    )
    assert response.status_code == 200

    assigned_client = await client_factory()
    await login(assigned_client, teacher["email"])

    published = await assigned_client.post(
        f"/teacher/courses/{ids['course_id']}/publish"
    )
    assert published.status_code == 200, published.text

    deleted = await assigned_client.delete(f"/teacher/courses/{ids['course_id']}")
    assert deleted.status_code == 200, deleted.text
    assert (
        await fetch_one(
            "SELECT id FROM courses WHERE id = :id", {"id": ids["course_id"]}
        )
        is None
    )
    assert (
        await fetch_one(
            "SELECT teacher_id FROM course_teachers WHERE course_id = :c",
            {"c": ids["course_id"]},
        )
        is None
    )
