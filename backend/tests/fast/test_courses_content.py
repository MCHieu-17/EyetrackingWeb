"""Khóa hợp đồng course/module/lesson/student và phân quyền quản lý."""

from __future__ import annotations

import pytest

from tests.conftest import (
    create_course,
    create_lesson,
    create_slide,
    create_user,
    execute,
    fetch_all,
    fetch_one,
    login,
    new_uuid,
)

pytestmark = pytest.mark.fast


async def test_create_course_contract(client):
    teacher = await create_user(role="teacher", email="t-create@example.com")
    await login(client, teacher["email"])
    response = await client.post(
        "/teacher/courses",
        json={"title": "Khóa mới", "description": "Mô tả", "requireCalibration": False},
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["title"] == "Khóa mới"
    assert body["status"] == "draft"
    assert body["isOwner"] is True
    assert body["showGazeDot"] is False
    assert body["showCameraPreview"] is False
    assert body["requireCalibration"] is False
    assert body["showChatbot"] is True
    assert body["lessonCount"] == 0
    assert body["students"] == 0


async def test_course_permissions_for_other_and_assigned_teacher(client_factory):
    owner = await create_user(role="teacher", email="owner@example.com")
    other = await create_user(role="teacher", email="other@example.com")
    assigned = await create_user(role="teacher", email="assigned@example.com")
    student = await create_user(email="student-course@example.com")
    ids = await create_course(
        teacher_id=owner["id"], student_id=student["id"], title="Private"
    )
    await execute(
        "INSERT INTO course_teachers (course_id, teacher_id) VALUES (:c, :t)",
        {"c": ids["course_id"], "t": assigned["id"]},
    )

    other_client = await client_factory()
    await login(other_client, other["email"])
    assert (
        await other_client.get(f"/teacher/courses/{ids['course_id']}")
    ).status_code == 403
    assert (
        await other_client.patch(
            f"/teacher/courses/{ids['course_id']}", json={"title": "Hack"}
        )
    ).status_code == 403

    assigned_client = await client_factory()
    await login(assigned_client, assigned["email"])
    tree = await assigned_client.get(f"/teacher/courses/{ids['course_id']}")
    assert tree.status_code == 200
    # Giáo viên được phân công là đồng chủ khóa: sửa metadata và publish được.
    assert (
        await assigned_client.patch(
            f"/teacher/courses/{ids['course_id']}", json={"title": "Đồng chủ sửa"}
        )
    ).status_code == 200
    courses = await assigned_client.get("/teacher/courses")
    assert courses.status_code == 200
    assert next(
        c for c in courses.json() if c["id"] == ids["course_id"]
    )["isOwner"] is True

    student_client = await client_factory()
    await login(student_client, student["email"])
    assert (await student_client.get(f"/teacher/courses/{ids['course_id']}")).status_code == 403


async def test_admin_can_manage_any_course(client):
    owner = await create_user(role="teacher", email="owner2@example.com")
    admin = await create_user(role="admin", email="admin-course@example.com")
    ids = await create_course(teacher_id=owner["id"])
    await login(client, admin["email"])
    response = await client.patch(
        f"/teacher/courses/{ids['course_id']}", json={"title": "Admin sửa"}
    )
    assert response.status_code == 200
    assert response.json()["title"] == "Admin sửa"


async def test_update_course_and_flags(client, client_factory):
    teacher = await create_user(role="teacher", email="t-update@example.com")
    student = await create_user(email="s-update@example.com")
    ids = await create_course(teacher_id=teacher["id"], student_id=student["id"])

    teacher_client = await client_factory()
    await login(teacher_client, teacher["email"])
    updated = await teacher_client.patch(
        f"/teacher/courses/{ids['course_id']}",
        json={"title": "Đổi tên", "description": "Mô tả mới", "status": "draft"},
    )
    assert updated.status_code == 200
    assert updated.json()["title"] == "Đổi tên"

    invalid = await teacher_client.patch(
        f"/teacher/courses/{ids['course_id']}", json={"status": "invalid"}
    )
    assert invalid.status_code == 422

    dot = await teacher_client.patch(
        f"/teacher/courses/{ids['course_id']}/gaze-dot",
        json={"showGazeDot": True},
    )
    assert dot.status_code == 200
    assert dot.json() == {"ok": True, "showGazeDot": True}

    calibration = await teacher_client.patch(
        f"/teacher/courses/{ids['course_id']}/require-calibration",
        json={"requireCalibration": False},
    )
    assert calibration.status_code == 200
    assert calibration.json() == {"ok": True, "requireCalibration": False}

    camera = await teacher_client.patch(
        f"/teacher/courses/{ids['course_id']}/camera-preview",
        json={"showCameraPreview": True},
    )
    assert camera.status_code == 200
    assert camera.json() == {"ok": True, "showCameraPreview": True}

    # PATCH metadata cũng nhận cờ camera và trả lại giá trị mới.
    metadata = await teacher_client.patch(
        f"/teacher/courses/{ids['course_id']}", json={"showCameraPreview": False}
    )
    assert metadata.status_code == 200
    assert metadata.json()["showCameraPreview"] is False

    chatbot = await teacher_client.patch(
        f"/teacher/courses/{ids['course_id']}/chatbot",
        json={"showChatbot": False},
    )
    assert chatbot.status_code == 200
    assert chatbot.json() == {"ok": True, "showChatbot": False}

    chatbot_metadata = await teacher_client.patch(
        f"/teacher/courses/{ids['course_id']}", json={"showChatbot": True}
    )
    assert chatbot_metadata.status_code == 200
    assert chatbot_metadata.json()["showChatbot"] is True

    # Học viên đã enroll thấy cache bị xoá qua API enrollments.
    student_client = await client_factory()
    await login(student_client, student["email"])
    enrollments = await student_client.get("/api/me/enrollments")
    assert enrollments.status_code == 200


async def test_module_lesson_and_reorder(client):
    teacher = await create_user(role="teacher", email="t-content@example.com")
    ids = await create_course(teacher_id=teacher["id"])
    await login(client, teacher["email"])

    module = await client.post(
        f"/teacher/courses/{ids['course_id']}/modules",
        json={"title": "Chương A"},
    )
    assert module.status_code == 201, module.text
    module_id = module.json()["id"]
    assert module.json()["orderIndex"] == 1

    lesson_one = await client.post(
        f"/teacher/modules/{module_id}/lessons", json={"title": "Bài A"}
    )
    assert lesson_one.status_code == 201
    lesson_two = await client.post(
        f"/teacher/modules/{module_id}/lessons", json={"title": "Bài B"}
    )
    assert lesson_two.status_code == 201

    quiz = await client.post(
        f"/teacher/modules/{module_id}/quizzes",
        json={"title": "Quiz A", "afterId": lesson_one.json()["id"]},
    )
    assert quiz.status_code == 201, quiz.text
    assert quiz.json()["kind"] == "quiz"
    assert quiz.json()["quizStatus"] == "draft"

    tree = await client.get(f"/teacher/courses/{ids['course_id']}")
    assert tree.status_code == 200
    node = next(item for item in tree.json() if item["id"] == module_id)
    lessons = node["lessons"]
    assert [item["title"] for item in lessons] == ["Bài A", "Quiz A", "Bài B"]

    reorder = await client.post(
        f"/teacher/modules/{module_id}/items/reorder",
        json={
            "items": [
                {"kind": "lesson", "id": lesson_two.json()["id"]},
                {"kind": "quiz", "id": quiz.json()["id"]},
                {"kind": "lesson", "id": lesson_one.json()["id"]},
            ]
        },
    )
    assert reorder.status_code == 200, reorder.text
    tree = await client.get(f"/teacher/courses/{ids['course_id']}")
    node = next(item for item in tree.json() if item["id"] == module_id)
    assert [item["title"] for item in node["lessons"]] == [
        "Bài B",
        "Quiz A",
        "Bài A",
    ]

    missing = await client.post(
        f"/teacher/modules/{module_id}/items/reorder",
        json={"items": [{"kind": "lesson", "id": lesson_one.json()["id"]}]},
    )
    assert missing.status_code == 400


async def test_students_add_and_remove(client):
    teacher = await create_user(role="teacher", email="t-students@example.com")
    student = await create_user(email="s-students@example.com")
    student_two = await create_user(email="s-students-2@example.com")
    ids = await create_course(teacher_id=teacher["id"])
    await create_lesson(module_id=ids["module_id"])
    await login(client, teacher["email"])

    directory = await client.get("/teacher/students?q=SV")
    assert directory.status_code == 200

    added = await client.post(
        f"/teacher/courses/{ids['course_id']}/students",
        json={
            "studentIds": [student["id"], student["id"], student_two["id"]]
        },
    )
    assert added.status_code == 201, added.text
    assert added.json()["added"] == 2
    roster = await client.get(f"/teacher/courses/{ids['course_id']}/students")
    assert roster.status_code == 200
    assert {row["id"] for row in roster.json()} == {
        student["id"],
        student_two["id"],
    }
    courses = await client.get("/teacher/courses")
    course_row = next(
        item for item in courses.json() if item["id"] == ids["course_id"]
    )
    assert course_row["students"] == 2
    assert course_row["attention"] is None
    enrollment = await fetch_one(
        "SELECT id, status FROM enrollments WHERE course_id = :c AND student_id = :s",
        {"c": ids["course_id"], "s": student["id"]},
    )
    assert enrollment["status"] == "active"

    removed = await client.delete(
        f"/teacher/courses/{ids['course_id']}/students/{student['id']}"
    )
    assert removed.status_code == 200
    roster = await client.get(f"/teacher/courses/{ids['course_id']}/students")
    assert [row["id"] for row in roster.json()] == [student_two["id"]]
    courses = await client.get("/teacher/courses")
    course_row = next(
        item for item in courses.json() if item["id"] == ids["course_id"]
    )
    assert course_row["students"] == 1
    assert (
        await fetch_one(
            "SELECT status FROM enrollments WHERE id = :id",
            {"id": enrollment["id"]},
        )
    )["status"] == "dropped"

    again = await client.delete(
        f"/teacher/courses/{ids['course_id']}/students/{student['id']}"
    )
    assert again.status_code == 200


async def test_course_student_lessons_lazy(client):
    teacher = await create_user(role="teacher", email="t-lazy@example.com")
    student = await create_user(email="s-lazy@example.com")
    other = await create_user(email="s-lazy-other@example.com")
    ids = await create_course(
        teacher_id=teacher["id"], student_id=student["id"]
    )
    lesson_id = await create_lesson(module_id=ids["module_id"])
    await login(client, teacher["email"])

    students = await client.get(f"/teacher/courses/{ids['course_id']}/students")
    assert students.status_code == 200, students.text
    [row] = students.json()
    assert row["lessons"] == []

    lessons = await client.get(
        f"/teacher/courses/{ids['course_id']}/students/{student['id']}/lessons"
    )
    assert lessons.status_code == 200, lessons.text
    [item] = lessons.json()
    assert item["lessonId"] == lesson_id
    assert item["attention"] is None
    assert item["mastery"] is None

    missing = await client.get(
        f"/teacher/courses/{ids['course_id']}/students/{other['id']}/lessons"
    )
    assert missing.status_code == 404


async def test_course_delete_cascades_content(client):
    teacher = await create_user(role="teacher", email="t-delete@example.com")
    ids = await create_course(teacher_id=teacher["id"])
    lesson_id = await create_lesson(module_id=ids["module_id"])
    await create_slide(lesson_id=lesson_id)
    await login(client, teacher["email"])

    response = await client.delete(f"/teacher/courses/{ids['course_id']}")
    assert response.status_code == 200
    assert await fetch_one(
        "SELECT id FROM courses WHERE id = :id", {"id": ids["course_id"]}
    ) is None
    assert await fetch_one(
        "SELECT id FROM lessons WHERE id = :id", {"id": lesson_id}
    ) is None
    assert await fetch_all(
        "SELECT id FROM slides WHERE lesson_id = :id", {"id": lesson_id}
    ) == []


async def test_course_delete_cascades_gaze_layouts(client):
    teacher = await create_user(role="teacher", email="t-delete-gaze@example.com")
    student = await create_user(email="s-delete-gaze@example.com")
    ids = await create_course(
        teacher_id=teacher["id"], student_id=student["id"]
    )
    lesson_id = await create_lesson(module_id=ids["module_id"])
    slide_id = await create_slide(lesson_id=lesson_id)

    session_id = new_uuid()
    view_id = new_uuid()
    layout_id = new_uuid()
    await execute(
        """
        INSERT INTO learning_sessions (id, enrollment_id, lesson_id, expires_at)
        VALUES (:id, :enrollment, :lesson, now() + interval '1 hour')
        """,
        {
            "id": session_id,
            "enrollment": ids["enrollment_id"],
            "lesson": lesson_id,
        },
    )
    await execute(
        """
        INSERT INTO content_views (id, session_id, slide_id, surface, sequence_no)
        VALUES (:id, :session, :slide, 'lesson', 0)
        """,
        {"id": view_id, "session": session_id, "slide": slide_id},
    )
    await execute(
        "INSERT INTO view_layouts (id, content_view_id, layout_no) "
        "VALUES (:id, :view, 0)",
        {"id": layout_id, "view": view_id},
    )
    await execute(
        """
        INSERT INTO gaze_samples
            (content_view_id, layout_id, client_batch_id, sequence, event_time,
             viewport_x, viewport_y, status)
        VALUES (:view, :layout, :batch, 0, now(), 0.5, 0.5, 'ok')
        """,
        {"view": view_id, "layout": layout_id, "batch": new_uuid()},
    )

    await login(client, teacher["email"])
    response = await client.delete(f"/teacher/courses/{ids['course_id']}")
    assert response.status_code == 200, response.text

    checks = [
        ("courses", "id", ids["course_id"]),
        ("learning_sessions", "id", session_id),
        ("content_views", "id", view_id),
        ("view_layouts", "id", layout_id),
        ("gaze_samples", "content_view_id", view_id),
    ]
    for table, column, value in checks:
        row = await fetch_one(
            f"SELECT count(*) AS n FROM {table} WHERE {column} = :value",
            {"value": value},
        )
        assert row["n"] == 0, f"{table} còn dữ liệu sau khi xóa khóa học"


async def test_outline_visibility_and_enrollment_cache(client_factory):
    teacher = await create_user(role="teacher", email="t-outline@example.com")
    student = await create_user(email="s-outline@example.com")
    ids = await create_course(
        teacher_id=teacher["id"], student_id=student["id"], status="published"
    )

    anonymous_enrolled = await client_factory()
    await login(anonymous_enrolled, student["email"])
    outline = await anonymous_enrolled.get(f"/api/courses/{ids['course_id']}")
    assert outline.status_code == 200
    assert outline.json()["title"] == "Test Course"
    assert outline.json()["requireCalibration"] is False
    assert outline.json()["showCameraPreview"] is False
    assert outline.json()["showChatbot"] is True

    other_student = await create_user(email="s-other@example.com")
    other_client = await client_factory()
    await login(other_client, other_student["email"])
    assert (await other_client.get(f"/api/courses/{ids['course_id']}")).status_code == 200

    draft_ids = await create_course(teacher_id=teacher["id"], status="draft")
    assert (
        await other_client.get(f"/api/courses/{draft_ids['course_id']}")
    ).status_code == 403

    # Access cache phải bị xoá khi thêm SV: draft đang 403 (đã cache
    # enrolled=false), thêm enrollment xong phải thành 404 ngay, không chờ TTL.
    draft_url = f"/api/courses/{draft_ids['course_id']}"
    teacher_client = await client_factory()
    await login(teacher_client, teacher["email"])
    added = await teacher_client.post(
        f"/teacher/courses/{draft_ids['course_id']}/students",
        json={"studentIds": [other_student["id"]]},
    )
    assert added.status_code == 201
    assert (await other_client.get(draft_url)).status_code == 404

    # Bật khung camera phải bump updated_at -> cache outline cũ bị bỏ qua.
    toggled = await teacher_client.patch(
        f"/teacher/courses/{ids['course_id']}/camera-preview",
        json={"showCameraPreview": True},
    )
    assert toggled.status_code == 200
    refreshed = await anonymous_enrolled.get(f"/api/courses/{ids['course_id']}")
    assert refreshed.status_code == 200
    assert refreshed.json()["showCameraPreview"] is True

    # Tắt trợ lý học tập cũng bump updated_at -> cache outline cũ bị bỏ qua.
    chatbot_off = await teacher_client.patch(
        f"/teacher/courses/{ids['course_id']}/chatbot",
        json={"showChatbot": False},
    )
    assert chatbot_off.status_code == 200
    chat_outline = await anonymous_enrolled.get(f"/api/courses/{ids['course_id']}")
    assert chat_outline.status_code == 200
    assert chat_outline.json()["showChatbot"] is False
