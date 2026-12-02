"""Admin phân công giáo viên vào khóa học.

Giáo viên trong `course_teachers` là đồng chủ khóa: `can_manage_course` coi họ
như `courses.owner_id` (xem `app/services/access.py`). Chủ gốc không nằm trong
bảng phân công và không thể bị bỏ qua đường này.
"""

from __future__ import annotations

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.helpers import escape_like
from app.core.rediscache import delete
from app.models.auth import User
from app.models.course import Course, CourseTeacher
from app.models.profile import TeacherProfile
from app.schemas.admin import (
    AdminCourseOut,
    AdminCourseTeachersOut,
    AdminTeacherBriefOut,
)
from app.services.access import course_access_key, validate_uuid

DEFAULT_LIMIT = 200


def _brief(user: User, profile: TeacherProfile | None) -> AdminTeacherBriefOut:
    return AdminTeacherBriefOut(
        id=user.id,
        name=user.full_name or user.email,
        email=user.email,
        teacher_code=profile.teacher_code if profile else None,
        department=profile.department if profile else None,
    )


def _search_filter(q: str | None):
    if not q or not q.strip():
        return None
    like = f"%{escape_like(q.strip())}%"
    return or_(
        Course.title.ilike(like, escape="\\"),
        User.full_name.ilike(like, escape="\\"),
        User.email.ilike(like, escape="\\"),
    )


async def list_courses(
    db: AsyncSession, *, q: str | None = None, limit: int = DEFAULT_LIMIT
) -> list[AdminCourseOut]:
    """Danh sách khóa kèm chủ khóa và số giáo viên được phân công."""
    teacher_counts = (
        select(
            CourseTeacher.course_id,
            func.count(CourseTeacher.teacher_id).label("teacher_count"),
        )
        .group_by(CourseTeacher.course_id)
        .subquery()
    )
    stmt = (
        select(
            Course,
            User,
            TeacherProfile,
            func.coalesce(teacher_counts.c.teacher_count, 0).label(
                "teacher_count"
            ),
        )
        .join(User, User.id == Course.owner_id)
        .outerjoin(TeacherProfile, TeacherProfile.user_id == User.id)
        .outerjoin(
            teacher_counts, teacher_counts.c.course_id == Course.id
        )
        .order_by(Course.updated_at.desc())
        .limit(limit)
    )
    search = _search_filter(q)
    if search is not None:
        stmt = stmt.where(search)
    rows = (await db.execute(stmt)).all()
    return [
        AdminCourseOut(
            id=course.id,
            title=course.title,
            status=course.status,
            owner=_brief(owner, profile),
            teacher_count=int(teacher_count),
            updated_at=course.updated_at,
        )
        for course, owner, profile, teacher_count in rows
    ]


async def list_teachers(
    db: AsyncSession, *, q: str | None = None, limit: int = DEFAULT_LIMIT
) -> list[AdminTeacherBriefOut]:
    """Giáo viên đang hoạt động để admin chọn phân công."""
    stmt = (
        select(User, TeacherProfile)
        .outerjoin(TeacherProfile, TeacherProfile.user_id == User.id)
        .where(
            User.deleted_at.is_(None),
            User.status == "active",
            User.role == "teacher",
        )
        .order_by(User.full_name)
        .limit(limit)
    )
    if q and q.strip():
        like = f"%{escape_like(q.strip())}%"
        stmt = stmt.where(
            or_(
                User.full_name.ilike(like, escape="\\"),
                User.email.ilike(like, escape="\\"),
                TeacherProfile.teacher_code.ilike(like, escape="\\"),
            )
        )
    rows = (await db.execute(stmt)).all()
    return [_brief(user, profile) for user, profile in rows]


async def _course_with_owner(
    db: AsyncSession, course_id: str
) -> tuple[Course, User, TeacherProfile | None]:
    validate_uuid(course_id, detail="Không tìm thấy khóa học")
    row = (
        await db.execute(
            select(Course, User, TeacherProfile)
            .join(User, User.id == Course.owner_id)
            .outerjoin(TeacherProfile, TeacherProfile.user_id == User.id)
            .where(Course.id == course_id)
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="Không tìm thấy khóa học"
        )
    course, owner, profile = row
    return course, owner, profile


async def get_course_teachers(
    db: AsyncSession, course_id: str
) -> AdminCourseTeachersOut:
    """Chủ khóa + danh sách giáo viên được phân công của một khóa."""
    course, owner, owner_profile = await _course_with_owner(db, course_id)
    rows = (
        await db.execute(
            select(User, TeacherProfile)
            .join(CourseTeacher, CourseTeacher.teacher_id == User.id)
            .outerjoin(TeacherProfile, TeacherProfile.user_id == User.id)
            .where(CourseTeacher.course_id == course.id)
            .order_by(User.full_name)
        )
    ).all()
    return AdminCourseTeachersOut(
        course_id=course.id,
        course_title=course.title,
        status=course.status,
        owner=_brief(owner, owner_profile),
        teachers=[_brief(user, profile) for user, profile in rows],
    )


async def assign_teacher(
    db: AsyncSession, course_id: str, teacher_id: str
) -> AdminCourseTeachersOut:
    """Thêm giáo viên vào khóa; idempotent nếu đã được phân công."""
    course, _, _ = await _course_with_owner(db, course_id)
    validate_uuid(teacher_id, detail="Không tìm thấy giáo viên")
    teacher = await db.get(User, teacher_id)
    if teacher is None or teacher.deleted_at is not None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="Không tìm thấy giáo viên"
        )
    if teacher.status != "active" or teacher.role != "teacher":
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="Tài khoản không phải giáo viên đang hoạt động",
        )
    if teacher.id == course.owner_id:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="Giáo viên này là chủ khóa học"
        )

    existing = await db.get(CourseTeacher, (course.id, teacher.id))
    if existing is None:
        db.add(CourseTeacher(course_id=course.id, teacher_id=teacher.id))
        try:
            await db.commit()
            await delete(course_access_key(teacher.id, course.id))
        except IntegrityError:
            # Hai request đồng thời: row đã tồn tại, coi như thành công.
            await db.rollback()
    return await get_course_teachers(db, course_id)


async def remove_teacher(
    db: AsyncSession, course_id: str, teacher_id: str
) -> AdminCourseTeachersOut:
    """Bỏ phân công giáo viên khỏi khóa; chủ khóa gốc không thu hồi được."""
    course, _, _ = await _course_with_owner(db, course_id)
    validate_uuid(teacher_id, detail="Không tìm thấy giáo viên")
    if teacher_id == course.owner_id:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="Không thể bỏ phân công chủ khóa học",
        )
    row = await db.get(CourseTeacher, (course.id, teacher_id))
    if row is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            detail="Giáo viên chưa được phân công vào khóa này",
        )
    await db.delete(row)
    await db.commit()
    await delete(course_access_key(teacher_id, course.id))
    return await get_course_teachers(db, course_id)
