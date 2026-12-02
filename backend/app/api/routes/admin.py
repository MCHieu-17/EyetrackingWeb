from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.access import escape_like, validate_uuid
from app.api.deps import require_roles, user_rate_limit
from app.core.ratelimit import rate_limit
from app.crud import user as user_crud
from app.db.session import get_db
from app.models.auth import User
from app.models.profile import StudentProfile, TeacherProfile
from app.schemas.admin import (
    AdminCourseOut,
    AdminCourseTeachersOut,
    AdminTeacherBriefOut,
    AssignCourseTeacherIn,
    PromoteStudentIn,
    PromoteStudentOut,
    StudentAdminOut,
)
from app.services import admin_courses as admin_courses_service

router = APIRouter(prefix="/admin", tags=["admin"])


async def _next_teacher_code(db: AsyncSession) -> str:
    """Sinh mã giảng viên kế tiếp dạng GV0001, GV0002, ..."""
    rows = await db.execute(
        select(TeacherProfile.teacher_code).where(
            TeacherProfile.teacher_code.like("GV%")
        )
    )
    max_number = 0
    for code in rows.scalars():
        suffix = code[2:]
        if suffix.isdigit():
            max_number = max(max_number, int(suffix))
    return f"GV{max_number + 1:04d}"


@router.get("/students", response_model=list[StudentAdminOut])
async def list_students(
    q: str | None = Query(default=None, max_length=100),
    _: User = Depends(require_roles("admin")),
    db: AsyncSession = Depends(get_db),
):
    """Danh sách sinh viên đang hoạt động để admin nâng cấp lên giáo viên."""
    stmt = (
        select(User, StudentProfile)
        .outerjoin(StudentProfile, StudentProfile.user_id == User.id)
        .where(
            User.deleted_at.is_(None),
            User.status == "active",
            User.role == "student",
        )
        .order_by(User.full_name)
        .limit(200)
    )
    if q and q.strip():
        like = f"%{escape_like(q.strip())}%"
        stmt = stmt.where(
            or_(
                User.full_name.ilike(like, escape="\\"),
                User.email.ilike(like, escape="\\"),
                StudentProfile.student_code.ilike(like, escape="\\"),
            )
        )
    rows = (await db.execute(stmt)).all()
    return [
        StudentAdminOut(
            id=user.id,
            name=user.full_name or user.email,
            email=user.email,
            student_code=student.student_code if student else None,
            program=student.program if student else None,
            avatar_url=user.avatar_url,
            created_at=user.created_at,
        )
        for user, student in rows
    ]


@router.post(
    "/students/{user_id}/promote",
    response_model=PromoteStudentOut,
    dependencies=[Depends(rate_limit(20, 60, "admin_promote"))],
)
async def promote_student(
    user_id: str,
    body: PromoteStudentIn,
    _: User = Depends(require_roles("admin")),
    db: AsyncSession = Depends(get_db),
):
    """Nâng cấp một sinh viên thành giáo viên (bỏ role student)."""
    validate_uuid(user_id, detail="Không tìm thấy sinh viên")
    user = await db.get(User, user_id)
    if user is None or user.deleted_at is not None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="Không tìm thấy sinh viên"
        )
    if user.status != "active":
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail="Tài khoản không hoạt động"
        )

    if user.role == "teacher":
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="Tài khoản đã là giáo viên"
        )
    if user.role != "student":
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail="Tài khoản không phải sinh viên"
        )

    teacher_code = (body.teacher_code or "").strip()
    if teacher_code:
        if len(teacher_code) > 30:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST, detail="Mã giảng viên quá dài"
            )
        existing = (
            await db.execute(
                select(TeacherProfile.user_id).where(
                    TeacherProfile.teacher_code == teacher_code
                )
            )
        ).scalar_one_or_none()
        if existing is not None:
            raise HTTPException(
                status.HTTP_409_CONFLICT, detail="Mã giảng viên đã tồn tại"
            )
    else:
        teacher_code = await _next_teacher_code(db)

    department = (
        body.department.strip()
        if body.department and body.department.strip()
        else None
    )

    try:
        teacher_profile = await db.get(TeacherProfile, user.id)
        if teacher_profile is None:
            db.add(
                TeacherProfile(
                    user_id=user.id,
                    teacher_code=teacher_code,
                    department=department,
                )
            )
        else:
            teacher_profile.teacher_code = teacher_code
            if department is not None:
                teacher_profile.department = department

        user.role = "teacher"
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="Mã giảng viên đã tồn tại, vui lòng chọn mã khác",
        )

    await user_crud.invalidate_auth_cache(user.id)
    return PromoteStudentOut(ok=True, teacher_code=teacher_code)


@router.get("/courses", response_model=list[AdminCourseOut])
async def list_courses(
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=200, ge=1, le=500),
    _: User = Depends(require_roles("admin")),
    db: AsyncSession = Depends(get_db),
):
    """Danh sách khóa học kèm chủ khóa và số giáo viên được phân công."""
    return await admin_courses_service.list_courses(db, q=q, limit=limit)


@router.get("/teachers", response_model=list[AdminTeacherBriefOut])
async def list_teachers(
    q: str | None = Query(default=None, max_length=100),
    limit: int = Query(default=200, ge=1, le=500),
    _: User = Depends(require_roles("admin")),
    db: AsyncSession = Depends(get_db),
):
    """Danh sách giáo viên đang hoạt động để phân công vào khóa."""
    return await admin_courses_service.list_teachers(db, q=q, limit=limit)


@router.get(
    "/courses/{course_id}/teachers", response_model=AdminCourseTeachersOut
)
async def get_course_teachers(
    course_id: str,
    _: User = Depends(require_roles("admin")),
    db: AsyncSession = Depends(get_db),
):
    """Chủ khóa và các giáo viên đang được phân công vào khóa."""
    return await admin_courses_service.get_course_teachers(db, course_id)


@router.post(
    "/courses/{course_id}/teachers",
    response_model=AdminCourseTeachersOut,
    dependencies=[Depends(user_rate_limit(60, 60, "admin_course_teacher"))],
)
async def assign_course_teacher(
    course_id: str,
    body: AssignCourseTeacherIn,
    _: User = Depends(require_roles("admin")),
    db: AsyncSession = Depends(get_db),
):
    """Phân công giáo viên vào khóa (đồng chủ khóa)."""
    return await admin_courses_service.assign_teacher(
        db, course_id, body.teacher_id
    )


@router.delete(
    "/courses/{course_id}/teachers/{teacher_id}",
    response_model=AdminCourseTeachersOut,
    dependencies=[Depends(user_rate_limit(60, 60, "admin_course_teacher"))],
)
async def remove_course_teacher(
    course_id: str,
    teacher_id: str,
    _: User = Depends(require_roles("admin")),
    db: AsyncSession = Depends(get_db),
):
    """Bỏ phân công giáo viên khỏi khóa."""
    return await admin_courses_service.remove_teacher(db, course_id, teacher_id)
