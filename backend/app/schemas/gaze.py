from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import (
    AliasChoices,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.schemas.common import CamelModel

# Dung sai khi kiểm tra vùng ảnh nằm trong viewport. `getBoundingClientRect`
# có thể trả số âm nhẹ khi slide bị cuộn lệch hoặc do làm tròn DPR.
TRANSFORM_TOLERANCE = 0.02


def _blank_transform_to_none(value: Any) -> Any:
    """Bundle cũ gửi `{}` khi chưa đo được ảnh: coi như không có transform."""
    if isinstance(value, dict) and not value:
        return None
    return value


class LearningSessionCreateIn(CamelModel):
    enrollment_id: str
    lesson_id: str
    course_visit_id: str | None = None
    device_fingerprint: str = Field(min_length=1, max_length=255)
    # Viewport lúc tạo phiên và viewport lúc calibration. Frontend quy đổi toạ
    # độ gaze từ viewport calibration sang viewport hiện tại khi cửa sổ
    # resize/move; zoom/fullscreen do display guard tạm dừng ghi gaze.
    viewport_width_px: int = Field(gt=0)
    viewport_height_px: int = Field(gt=0)
    calibration_width_px: int = Field(gt=0)
    calibration_height_px: int = Field(gt=0)
    device_pixel_ratio: float = Field(gt=0)
    tracking_consent: bool = True
    quiz_attempt_id: str | None = None


class LearningSessionOut(CamelModel):
    id: str
    enrollment_id: str
    lesson_id: str
    course_visit_id: str | None = None
    device_id: str
    # Đã có model calibration (.ubj) cho (user, device) → có thể stream gaze thật.
    calibrated: bool = False
    status: str
    tracking_consent: bool
    # first: lần đầu mở bài → tracking gaze.
    # continue: vào lại bài đã có phiên trước → ghi gaze vào phiên cũ.
    mode: str = "first"
    viewport_width_px: int | None = None
    viewport_height_px: int | None = None
    calibration_width_px: int | None = None
    calibration_height_px: int | None = None
    device_pixel_ratio: float | None = None
    calibration_id: str | None = None
    quiz_attempt_id: str | None = None
    expires_at: str | None = None
    pipeline_version: str | None = None


class LearningSessionEndIn(CamelModel):
    status: str = Field(default="completed", pattern="^(completed|aborted)$")


class PresentationCreateIn(CamelModel):
    # UUID do client sinh cho mỗi lần vào slide. Retry cùng UUID là idempotent;
    # UUID mới luôn tạo content_view mới kể cả khi quay lại slide cũ.
    client_presentation_id: UUID | None = None
    # Thời điểm thực tế client vào slide; server kẹp về [now - 5 phút, now].
    entered_at: datetime | None = None
    slide_id: str | None = None
    surface: str = Field(pattern="^(lesson|quiz)$")
    # Legacy: client cũ vẫn gửi sequenceNo. Bỏ trống thì server cấp max + 1.
    sequence_no: int | None = Field(default=None, ge=0)


class PresentationOut(CamelModel):
    id: str
    session_id: str
    slide_id: str | None = None
    surface: str
    sequence_no: int
    started_at: str


class LayoutRectIn(CamelModel):
    model_config = ConfigDict(allow_inf_nan=False)

    # Chấp nhận cả payload mới (`code`) và payload cũ (`semanticCode`).
    code: str = Field(
        min_length=1,
        max_length=64,
        validation_alias=AliasChoices("code", "semanticCode", "semantic_code"),
    )
    element_key: str = Field(default="", max_length=128)
    x_min: float
    y_min: float
    x_max: float
    y_max: float


class ImageTransformIn(CamelModel):
    """Vùng ảnh PDF đã vẽ, chuẩn hoá theo viewport (client đo).

    Chỉ nhận rect hữu hạn, dương và nằm trong viewport; rect sai hệ toạ độ
    hoặc canvas chưa paint (ví dụ 300×150 mặc định) bị từ chối thay vì lưu.
    """

    model_config = ConfigDict(allow_inf_nan=False)

    left: float
    top: float
    width: float = Field(gt=0)
    height: float = Field(gt=0)

    @model_validator(mode="after")
    def _inside_viewport(self) -> "ImageTransformIn":
        if self.left < -TRANSFORM_TOLERANCE or self.top < -TRANSFORM_TOLERANCE:
            raise ValueError("imageTransform nằm ngoài viewport")
        if self.left + self.width > 1 + TRANSFORM_TOLERANCE:
            raise ValueError("imageTransform tràn ngang viewport")
        if self.top + self.height > 1 + TRANSFORM_TOLERANCE:
            raise ValueError("imageTransform tràn dọc viewport")
        return self


class LayoutCreateIn(CamelModel):
    layout_id: UUID | None = None
    sequence_no: int = Field(ge=0)
    layout_generation: int = Field(ge=0)
    # Chỉ còn để phát hiện tab frontend cũ; payload mới không gửi field này.
    coordinate_space: str | None = Field(
        default=None, pattern="^(current-v1|original-v1)$"
    )
    image_transform: ImageTransformIn | None = None
    rects: list[LayoutRectIn] = Field(default_factory=list)

    @field_validator("image_transform", mode="before")
    @classmethod
    def _blank_transform(cls, value: Any) -> Any:
        return _blank_transform_to_none(value)


class LayoutOut(CamelModel):
    id: str
    presentation_id: str
    layout_generation: int
    captured_at: str


class GazeSampleBatchIn(CamelModel):
    sequence: int = Field(ge=0)
    event_time: str
    viewport_x: float | None = None
    viewport_y: float | None = None
    status: str = Field(pattern="^(ok|no_face|error|offscreen)$")
    quality_flags: dict = Field(default_factory=dict)


class GazeBatchLayoutIn(CamelModel):
    """Layout ghi kèm batch gaze (client cấp id) để không cần round-trip riêng."""

    id: UUID
    layout_no: int = Field(ge=0)
    image_transform: ImageTransformIn | None = None
    rects: list[LayoutRectIn] = Field(default_factory=list)

    @field_validator("image_transform", mode="before")
    @classmethod
    def _blank_transform(cls, value: Any) -> Any:
        return _blank_transform_to_none(value)


class GazeBatchCreateIn(CamelModel):
    batch_id: UUID
    presentation_id: str
    layout_id: str | None = None
    sequence_start: int = Field(ge=0)
    sequence_end: int = Field(ge=0)
    # Layout mới dùng bởi batch này. Backend upsert trong cùng transaction với
    # sample để mẫu đầu tiên đã trỏ đúng layout, không phải chờ POST /layouts.
    layouts: list[GazeBatchLayoutIn] = Field(default_factory=list, max_length=8)
    samples: list[GazeSampleBatchIn] = Field(min_length=1, max_length=2000)


class GazeBatchAckOut(CamelModel):
    ok: bool = True
    batch_id: str
    received: int
    stored: int
    duplicate: int
    rejected: int


class GazeTokenOut(CamelModel):
    """Token ngắn hạn cho gaze service (xem `app.services.gaze_token`)."""

    token: str
    expires_in: int
