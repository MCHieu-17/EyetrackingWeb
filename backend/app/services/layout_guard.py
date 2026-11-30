"""Kiểm tra hình học layout do client ghi (`slide_rect` + khung slide).

`slide_rect` là vùng ảnh PDF đã vẽ, chuẩn hoá theo viewport. Client cũ từng
gửi kích thước mặc định của `<canvas>` (300×150) khi trang PDF chưa paint,
khiến replay vẽ slide bé tí và worker map gaze sai. Module này là một chốt
chặn ở biên (ingest) và đồng thời cung cấp heuristic cho tab Trực quan hoá
để cảnh báo layout đáng ngờ đã ghi trước đó.

Không đọc DB, không phụ thuộc FastAPI để dùng lại được trong script sửa dữ
liệu và trong test.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

# Ảnh PDF luôn chiếm gần đủ một chiều của khung slide (fit theo
# `min(khung/trang)`), nên tỷ lệ diện tích thấp hơn ngưỡng này gần như chắc
# chắn là rect rác: với khung 16:9, rect 300×150 của canvas chưa paint chỉ
# chiếm ~8–14% ở viewport desktop. Ngưỡng 0.2 tương ứng trang PDF dọc hơn
# 1:2.8 hoặc ngang hơn 8.9:1 — không phải hình dạng của slide bài giảng.
MIN_IMAGE_AREA_RATIO = 0.2
# Khi layout thiếu khung slide để so: vùng ảnh thật luôn chiếm >= 5% viewport.
MIN_IMAGE_VIEWPORT_AREA = 0.05
# Dung sai khung khi kiểm tra tâm ảnh nằm trong khung slide.
FRAME_SLACK = 0.1
# Dung sai khi so hai layout đã chuẩn hoá (sai số làm tròn của client).
GEOMETRY_EPS = 1e-4

Box = tuple[float, float, float, float]


def _num(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        number = float(value)
    elif isinstance(value, str):
        try:
            number = float(value)
        except ValueError:
            return None
    else:
        return None
    if number != number or number in (float("inf"), float("-inf")):
        return None
    return number


def rect_box(data: Mapping[str, Any] | None) -> Box | None:
    """Đọc `{left, top, width, height}`; trả None nếu thiếu/không hợp lệ."""
    if not data:
        return None
    left = _num(data.get("left"))
    top = _num(data.get("top"))
    width = _num(data.get("width"))
    height = _num(data.get("height"))
    if left is None or top is None or width is None or height is None:
        return None
    if width <= 0 or height <= 0:
        return None
    return (left, top, width, height)


def slide_frame_box(elements: Iterable[Mapping[str, Any]] | None) -> Box | None:
    """Khung `[data-aoi="slide"]` (rect đầu tiên có code `slide`)."""
    for item in elements or ():
        if not isinstance(item, Mapping):
            continue
        code = item.get("code") or item.get("semanticCode") or item.get("semantic_code")
        if code != "slide":
            continue
        x_min = _num(item.get("xMin", item.get("x_min")))
        y_min = _num(item.get("yMin", item.get("y_min")))
        x_max = _num(item.get("xMax", item.get("x_max")))
        y_max = _num(item.get("yMax", item.get("y_max")))
        if None in (x_min, y_min, x_max, y_max):
            continue
        width = x_max - x_min
        height = y_max - y_min
        if width <= 0 or height <= 0:
            continue
        return (x_min, y_min, width, height)
    return None


def transform_suspicious(
    slide_rect: Mapping[str, Any] | None,
    elements: Iterable[Mapping[str, Any]] | None,
    *,
    has_slide: bool,
) -> bool:
    """`slide_rect` có đáng ngờ so với khung slide đã đo cùng lúc?"""
    box = rect_box(slide_rect)
    if not has_slide:
        # Quiz không có PDF: không có vùng ảnh để kiểm tra.
        return False
    if box is None:
        return True
    left, top, width, height = box
    if width > 1.05 or height > 1.05:
        return True
    frame = slide_frame_box(elements)
    if frame is None:
        # Thiếu khung để so: chỉ chặn rect gần như vô nghĩa.
        return width * height < MIN_IMAGE_VIEWPORT_AREA
    frame_x, frame_y, frame_w, frame_h = frame
    if frame_w <= 0 or frame_h <= 0:
        return width * height < MIN_IMAGE_VIEWPORT_AREA
    if width * height < MIN_IMAGE_AREA_RATIO * frame_w * frame_h:
        return True
    centre_x = left + width / 2
    centre_y = top + height / 2
    slack_x = frame_w * FRAME_SLACK
    slack_y = frame_h * FRAME_SLACK
    return not (
        frame_x - slack_x <= centre_x <= frame_x + frame_w + slack_x
        and frame_y - slack_y <= centre_y <= frame_y + frame_h + slack_y
    )


def _rects_equal(
    left: Iterable[Mapping[str, Any]] | None,
    right: Iterable[Mapping[str, Any]] | None,
) -> bool:
    left_list = list(left or ())
    right_list = list(right or ())
    if len(left_list) != len(right_list):
        return False
    for first, second in zip(left_list, right_list, strict=True):
        if (first.get("code") or "") != (second.get("code") or ""):
            return False
        if (first.get("elementKey") or "") != (second.get("elementKey") or ""):
            return False
        for key in ("xMin", "yMin", "xMax", "yMax"):
            a = _num(first.get(key))
            b = _num(second.get(key))
            if a is None or b is None or abs(a - b) > GEOMETRY_EPS:
                return False
    return True


def layouts_equal(
    slide_rect_a: Mapping[str, Any] | None,
    elements_a: Iterable[Mapping[str, Any]] | None,
    slide_rect_b: Mapping[str, Any] | None,
    elements_b: Iterable[Mapping[str, Any]] | None,
) -> bool:
    """Hai layout có cùng hình học? Dùng để phân biệt retry với xung đột."""
    box_a = rect_box(slide_rect_a)
    box_b = rect_box(slide_rect_b)
    if (box_a is None) != (box_b is None):
        return False
    if box_a is not None and box_b is not None:
        if any(abs(a - b) > GEOMETRY_EPS for a, b in zip(box_a, box_b, strict=True)):
            return False
    return _rects_equal(elements_a, elements_b)
