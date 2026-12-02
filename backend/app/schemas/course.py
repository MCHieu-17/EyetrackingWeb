from datetime import datetime
from typing import Literal

from pydantic import Field, model_validator

from app.schemas.common import CamelModel

# Hướng chặn chuyển slide của giới hạn thời gian tối thiểu mỗi slide.
SlideDwellScope = Literal["forward", "backward", "both"]


class CourseCreateIn(CamelModel):
    title: str = Field(min_length=1, max_length=255)
    description: str | None = None
    # Hiển thị chấm điểm nhìn cho sinh viên (áp cho mọi bài giảng + bài tập).
    show_gaze_dot: bool = False
    # Hiển thị khung xem trước camera cho sinh viên trong lúc học.
    show_camera_preview: bool = False
    # Bắt buộc kiểm tra camera + hiệu chỉnh trước khi vào học.
    require_calibration: bool = True
    # Cho phép dùng trợ lý học tập trong cả khóa (ẩn/hiện toàn bộ khóa).
    show_chatbot: bool = True
    # Bắt buộc ở lại mỗi slide ít nhất `slide_min_dwell_seconds` giây.
    slide_min_dwell_enabled: bool = False
    slide_min_dwell_seconds: int = Field(default=15, ge=1, le=600)
    slide_min_dwell_scope: SlideDwellScope = "forward"


class CourseUpdateIn(CamelModel):
    title: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = None
    status: str | None = Field(default=None, pattern="^(draft|published|archived)$")
    show_gaze_dot: bool | None = None
    show_camera_preview: bool | None = None
    require_calibration: bool | None = None
    show_chatbot: bool | None = None
    slide_min_dwell_enabled: bool | None = None
    slide_min_dwell_seconds: int | None = Field(default=None, ge=1, le=600)
    slide_min_dwell_scope: SlideDwellScope | None = None


class CourseSlideDwellIn(CamelModel):
    """Cập nhật riêng thiết lập giới hạn thời gian mỗi slide.

    Ba trường đi cùng nhau trong một request nên route không cần hai lần ghi
    và không có trạng thái trung gian (bật nhưng thiếu số giây).
    """

    slide_min_dwell_enabled: bool | None = None
    slide_min_dwell_seconds: int | None = Field(default=None, ge=1, le=600)
    slide_min_dwell_scope: SlideDwellScope | None = None

    @model_validator(mode="after")
    def _require_any_field(self) -> "CourseSlideDwellIn":
        if (
            self.slide_min_dwell_enabled is None
            and self.slide_min_dwell_seconds is None
            and self.slide_min_dwell_scope is None
        ):
            raise ValueError("Cần ít nhất một trường thiết lập thời gian slide")
        return self


class ModuleCreateIn(CamelModel):
    title: str = Field(min_length=1, max_length=255)


class ModuleItemRef(CamelModel):
    kind: str = Field(pattern="^(lesson|quiz)$")
    id: str


class ModuleItemsReorderIn(CamelModel):
    items: list[ModuleItemRef] = Field(min_length=1)


class LessonCreateIn(CamelModel):
    title: str = Field(min_length=1, max_length=255)


class LessonUpdateIn(CamelModel):
    title: str | None = Field(default=None, min_length=1, max_length=255)


class CourseGazeDotIn(CamelModel):
    show_gaze_dot: bool


class CourseShowCameraPreviewIn(CamelModel):
    show_camera_preview: bool


class CourseRequireCalibrationIn(CamelModel):
    require_calibration: bool


class CourseShowChatbotIn(CamelModel):
    show_chatbot: bool


class StudentsAddIn(CamelModel):
    student_ids: list[str]


class StudentDirectoryOut(CamelModel):
    id: str
    name: str
    code: str
    email: str | None = None
    color: str


class LessonNodeOut(CamelModel):
    id: str
    title: str
    kind: str = "lesson"  # 'lesson' | 'quiz'
    slides: int
    # Trạng thái index RAG của các slide trong lesson hiện hành.
    slides_ready: int = 0
    slides_failed: int = 0
    slides_pending: int = 0
    quiz_id: str | None = None
    quiz_status: str | None = None
    question_count: int = 0
    duration_minutes: int | None = None
    due_at: datetime | None = None


class ModuleNodeOut(CamelModel):
    id: str
    title: str
    lessons: list[LessonNodeOut]


class TeacherCourseOut(CamelModel):
    id: str
    title: str
    description: str
    gradient: str
    status: str
    students: int
    attention: float | None = None
    sessions: int
    updated_at: datetime
    is_owner: bool = True
    lesson_count: int = 0
    show_gaze_dot: bool = False  # cờ cấp khóa: cho SV thấy chấm điểm nhìn
    show_camera_preview: bool = False  # cờ cấp khóa: cho SV thấy khung camera
    require_calibration: bool = True  # cờ cấp khóa: bắt buộc hiệu chỉnh trước khi học
    show_chatbot: bool = True  # cờ cấp khóa: cho SV dùng trợ lý học tập
    # Cờ cấp khóa: bắt buộc ở lại mỗi slide ít nhất N giây trước khi chuyển.
    slide_min_dwell_enabled: bool = False
    slide_min_dwell_seconds: int = 15
    slide_min_dwell_scope: SlideDwellScope = "forward"


class LessonItemOut(CamelModel):
    id: str
    title: str
    kind: str = "lesson"  # 'lesson' | 'quiz'
    slide_count: int
    quiz_id: str | None = None
    quiz_status: str | None = None
    question_count: int = 0
    duration_minutes: int | None = None
    due_at: datetime | None = None


class ModuleItemOut(CamelModel):
    id: str
    order_index: int
    title: str
    lessons: list[LessonItemOut]


class CourseOutlineOut(CamelModel):
    id: str
    title: str
    modules: list[ModuleItemOut]
    # Cờ cấp khóa: SV thấy chấm điểm nhìn ở MỌI bài giảng và bài tập của khóa.
    show_gaze_dot: bool = False
    # Cờ cấp khóa: SV thấy khung xem trước camera trong lúc học.
    show_camera_preview: bool = False
    # Cờ cấp khóa: bắt buộc hiệu chỉnh trước khi vào học.
    require_calibration: bool = True
    # Cờ cấp khóa: cho sinh viên dùng trợ lý học tập trong mọi bài của khóa.
    show_chatbot: bool = True
    # Cờ cấp khóa: bắt buộc ở lại mỗi slide ít nhất N giây trước khi chuyển.
    slide_min_dwell_enabled: bool = False
    slide_min_dwell_seconds: int = 15
    slide_min_dwell_scope: SlideDwellScope = "forward"


class CourseSummaryOut(CamelModel):
    id: str
    title: str
    thumbnail_url: str | None
    teacher_name: str
    module_count: int
    lesson_count: int
    gradient: str
    require_calibration: bool = True


class EnrolledCourseOut(CamelModel):
    enrollment_id: str
    enrolled_at: datetime
    status: str
    course: CourseSummaryOut


class SlideOut(CamelModel):
    id: str
    title: str
    pdf_url: str | None = None
    page_number: int = 1
    page_count: int = 1
    source_format: str | None = None


class SlideAdminOut(CamelModel):
    id: str
    order_index: int
    title: str
    pdf_url: str | None = None
    page_number: int = 1
    page_count: int = 1
    source_format: str | None = None
    embedding_status: str = "none"
    embedding_error: str | None = None


class SlideImportJobOut(CamelModel):
    id: str
    status: str
    filename: str
    page_count: int | None = None
    error: str | None = None
    created_at: datetime
    finished_at: datetime | None = None


class StudentLessonOut(CamelModel):
    lesson_id: str
    attention: float | None = None
    mastery: float | None = None


class StudentRowOut(CamelModel):
    id: str
    name: str
    code: str
    color: str
    avatar_url: str | None = None
    attention: float | None = None
    last_active: str | None = None
    status: str
    lessons: list[StudentLessonOut]



