from datetime import datetime

from pydantic import Field

from app.schemas.common import CamelModel


class StudentAdminOut(CamelModel):
    id: str
    name: str
    email: str
    student_code: str | None = None
    program: str | None = None
    avatar_url: str | None = None
    created_at: datetime


class AdminTeacherBriefOut(CamelModel):
    id: str
    name: str
    email: str
    teacher_code: str | None = None
    department: str | None = None


class AdminCourseOut(CamelModel):
    id: str
    title: str
    status: str
    owner: AdminTeacherBriefOut | None = None
    teacher_count: int = 0
    updated_at: datetime


class AdminCourseTeachersOut(CamelModel):
    course_id: str
    course_title: str
    status: str
    owner: AdminTeacherBriefOut | None = None
    teachers: list[AdminTeacherBriefOut] = Field(default_factory=list)


class AssignCourseTeacherIn(CamelModel):
    teacher_id: str = Field(min_length=1, max_length=64)


class PromoteStudentIn(CamelModel):
    teacher_code: str | None = Field(default=None, max_length=30)
    department: str | None = Field(default=None, max_length=150)


class PromoteStudentOut(CamelModel):
    ok: bool = True
    teacher_code: str
