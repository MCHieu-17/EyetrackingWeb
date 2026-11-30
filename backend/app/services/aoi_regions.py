"""Đánh giá geometry AOI giao diện trên snapshot layout.

`view_layouts.elements` lưu rect của mọi phần tử `[data-aoi]` tại thời điểm
ghi. Module này là nguồn duy nhất quy đổi geometry AOI UI (selector, anchor)
thành rect cụ thể. Worker metrics và màn hình replay cùng dùng một
implementation để nhãn hiển thị khớp với nhãn đã lưu trong `gaze_samples`.

Chỉ rect suy ra từ snapshot mới là bằng chứng "vùng này có trên màn hình của
người học lúc ghi". Rect tuyệt đối trong `aois.geometry` (dữ liệu cũ, không có
selector/anchor) không còn được dùng: nó không tương ứng với phần tử nào trong
layout và từng làm replay vẽ khung `pdf`/`sidebar`/`topbar` đè lên slide.
"""

from __future__ import annotations

import math
import re

from app.models.aoi import Aoi

NO_LABEL_CODE = "no_label"
_SELECTOR_RE = re.compile(r"\[data-aoi=['\"]?([^'\"]+)['\"]?\]")


def inside(x: float, y: float, geometry: dict) -> bool:
    try:
        return (
            float(geometry["xMin"]) <= x <= float(geometry["xMax"])
            and float(geometry["yMin"]) <= y <= float(geometry["yMax"])
        )
    except (KeyError, TypeError, ValueError):
        return False


def area(geometry: dict) -> float:
    try:
        return max(
            0.0,
            (float(geometry["xMax"]) - float(geometry["xMin"]))
            * (float(geometry["yMax"]) - float(geometry["yMin"])),
        )
    except (KeyError, TypeError, ValueError):
        return 0.0


def elements_by_code(elements: list[dict]) -> dict[str, list[dict]]:
    """Gom mọi rect theo code; một code có thể có nhiều instance."""
    by_code: dict[str, list[dict]] = {}
    for element in elements:
        code = str(element.get("code") or element.get("semanticCode") or "")
        if not code:
            continue
        by_code.setdefault(code, []).append(element)
    return by_code


def normalise_rect(rect: dict) -> dict | None:
    """Chuẩn hoá rect viewport: hữu hạn, đúng thứ tự, nằm trong [0,1].

    Rect do client gửi luôn bị kẹp theo viewport, nhưng dữ liệu cũ có thể vượt
    biên hoặc đảo trục. Rect không còn diện tích sau khi kẹp bị bỏ.
    """
    try:
        x_min = float(rect["xMin"])
        y_min = float(rect["yMin"])
        x_max = float(rect["xMax"])
        y_max = float(rect["yMax"])
    except (KeyError, TypeError, ValueError):
        return None
    if not all(math.isfinite(value) for value in (x_min, y_min, x_max, y_max)):
        return None
    x_min, x_max = sorted((x_min, x_max))
    y_min, y_max = sorted((y_min, y_max))
    x_min = min(1.0, max(0.0, x_min))
    x_max = min(1.0, max(0.0, x_max))
    y_min = min(1.0, max(0.0, y_min))
    y_max = min(1.0, max(0.0, y_max))
    if x_max <= x_min or y_max <= y_min:
        return None
    return {"xMin": x_min, "yMin": y_min, "xMax": x_max, "yMax": y_max}


def rects_for(row: Aoi, rect_by_code: dict[str, list[dict]]) -> list[dict]:
    """Quy đổi geometry của một AOI UI thành rect cụ thể từ snapshot layout.

    Chỉ selector và anchor trỏ vào phần tử `[data-aoi]` đã đo mới sinh rect.
    Rect tuyệt đối trong geometry là di sản của reader bố cục cố định; trên
    reader hiện tại nó không chứng minh được vùng có mặt trên màn hình nên
    không được dùng (xem `scripts/prune_legacy_ui_aois.py`).
    """
    geometry = row.geometry or {}
    anchor = geometry.get("anchor")
    if anchor:
        rects: list[dict] = []
        for anchor_rect in rect_by_code.get(str(anchor), []):
            base = normalise_rect(anchor_rect)
            if base is None:
                continue
            try:
                relative = {
                    "xMin": base["xMin"]
                    + float(geometry["xMin"]) * (base["xMax"] - base["xMin"]),
                    "yMin": base["yMin"]
                    + float(geometry["yMin"]) * (base["yMax"] - base["yMin"]),
                    "xMax": base["xMin"]
                    + float(geometry["xMax"]) * (base["xMax"] - base["xMin"]),
                    "yMax": base["yMin"]
                    + float(geometry["yMax"]) * (base["yMax"] - base["yMin"]),
                }
            except (KeyError, TypeError, ValueError):
                continue
            converted = normalise_rect(relative)
            if converted is not None:
                rects.append(converted)
        return rects
    selector = str(geometry.get("selector") or "")
    match = _SELECTOR_RE.search(selector)
    if not match:
        return []
    rects = []
    for element in rect_by_code.get(match.group(1), []):
        converted = normalise_rect(element)
        if converted is not None:
            rects.append(converted)
    return rects


def ui_aoi_label(
    x: float,
    y: float,
    aois: list[Aoi],
    elements: list[dict],
) -> str:
    """Một nhãn UI duy nhất: tên AOI cụ thể nhất hoặc UI_NO_LABEL."""
    rect_by_code = elements_by_code(elements)
    matches: list[tuple[int, float, str, str]] = []
    for row in aois:
        # Container chỉ gom nhóm; nhãn UI luôn lấy từ leaf cụ thể.
        if not row.is_active or row.is_container or row.code == NO_LABEL_CODE:
            continue
        for rect in rects_for(row, rect_by_code):
            if inside(x, y, rect):
                matches.append(
                    (
                        0 if row.kind == "custom" else 1,
                        area(rect),
                        row.code,
                        (row.name or "").strip(),
                    )
                )
    if not matches:
        return "UI_NO_LABEL"

    _, _, _, name = min(
        matches,
        key=lambda item: (item[0], item[1], item[2]),
    )
    return name or "UI_NO_LABEL"


def ui_regions(aois: list[Aoi], elements: list[dict]) -> list[dict]:
    """Trả rect cụ thể của từng AOI UI cho màn hình replay.

    Bao gồm cả AOI đang tắt để giáo viên thấy vùng đã bỏ đánh dấu; frontend
    quyết định làm mờ chúng. Container và no_label bị bỏ qua.
    """
    rect_by_code = elements_by_code(elements)
    out: list[dict] = []
    for row in aois:
        if row.is_container or row.code == NO_LABEL_CODE:
            continue
        rects = rects_for(row, rect_by_code)
        if not rects:
            continue
        out.append(
            {
                "code": row.code,
                "name": row.name,
                "kind": row.kind,
                "label": row.label,
                "is_active": row.is_active,
                "rects": rects,
            }
        )
    return out
