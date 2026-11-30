#!/usr/bin/env python3
"""Dựng lại `view_layouts.slide_rect` đã ghi sai (canvas PDF chưa paint).

Lỗi gốc: bản reader cũ tin rect của `<canvas>` trước khi PDF.js vẽ xong, nên
`slide_rect` bị ghi bằng 300×150 (kích thước mặc định của canvas) trong khi
khung slide thật rộng ~900×500. Hệ quả: replay vẽ slide bé tí và sample gaze
map sai (`slide_x/y`, `aoi_label`, heatmap, `aoi_stats`).

Script dựng lại đúng vùng ảnh PDF từ khung `[data-aoi="slide"]` đã đo cùng
layout (`elements`) cộng kích thước trang trong PDF gốc, đánh dấu các
`content_views` liên quan là `pending` và enqueue `analyze_lesson` để worker
tính lại dữ liệu dẫn xuất. View đã sửa ở lần chạy trước nhưng chưa phân tích
lại thì chỉ định bằng `--reanalyze-view <uuid>`.

Chạy trong container backend (cần `DATABASE_URL`, `MEDIA_DIR`, pypdf):

    # dry-run (mặc định, không đổi gì)
    docker compose run --rm --user root -v "$PWD/scripts:/scripts:ro" \
        backend python /scripts/repair_view_layouts.py

    # áp dụng thật
    docker compose run --rm --user root -v "$PWD/scripts:/scripts:ro" \
        backend python /scripts/repair_view_layouts.py \
        --apply --confirm-repair-layouts

    # chỉ phân tích lại một lượt xem đã sửa layout trước đó
    docker compose run --rm --user root -v "$PWD/scripts:/scripts:ro" \
        backend python /scripts/repair_view_layouts.py \
        --apply --confirm-repair-layouts --reanalyze-view <view-id>
"""

from __future__ import annotations

import argparse
import asyncio
import io
import json
import os
import sys
from dataclasses import dataclass
from typing import Any

import asyncpg
from pypdf import PdfReader

# Script chạy bằng `python /scripts/...` nên /app không nằm trên sys.path.
if "/app" not in sys.path and os.path.isdir("/app/app"):
    sys.path.insert(0, "/app")

from app.services import media_storage  # noqa: E402
from app.services.layout_guard import (  # noqa: E402
    slide_frame_box,
    transform_suspicious,
)

QUERY = """
SELECT vl.id,
       vl.content_view_id,
       vl.layout_no,
       vl.slide_rect,
       vl.elements,
       cv.sequence_no,
       sl.lesson_id,
       sl.page_number,
       l.pdf_asset_id,
       ma.object_key
FROM view_layouts vl
JOIN content_views cv ON cv.id = vl.content_view_id
JOIN slides sl ON sl.id = cv.slide_id
JOIN lessons l ON l.id = sl.lesson_id
LEFT JOIN media_assets ma ON ma.id = l.pdf_asset_id
ORDER BY vl.captured_at, vl.layout_no
"""

PageSize = tuple[float, float]


@dataclass
class Plan:
    layout_id: Any
    view_id: Any
    layout_no: int
    lesson_id: Any
    before: dict
    after: dict
    note: str


def _json(value: Any, *, fallback: Any) -> Any:
    if value is None:
        return fallback
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return fallback
    return value


def _round(rect: dict) -> dict:
    return {key: round(float(rect[key]), 6) for key in ("left", "top", "width", "height")}


def _fmt(rect: dict | None) -> str:
    if not rect:
        return "{}"
    try:
        return "{left:.3f} {top:.3f} {width:.3f} {height:.3f}".format(**rect)
    except (TypeError, ValueError, KeyError):
        return "?"


def _load_page_sizes(object_key: str | None) -> list[PageSize] | None:
    if not object_key:
        return None
    try:
        data = media_storage.get_bytes(object_key)
    except Exception:  # noqa: BLE001 - thiếu/không đọc được file: bỏ qua
        return None
    try:
        reader = PdfReader(io.BytesIO(data))
        return [(float(page.mediabox.width), float(page.mediabox.height)) for page in reader.pages]
    except Exception:  # noqa: BLE001 - PDF hỏng: coi như không biết kích thước
        return None


def _fit(frame: tuple[float, float, float, float], size: PageSize | None) -> dict:
    """Vùng ảnh PDF fit trong khung, giống `fittedImageTransform` của reader."""
    frame_x, frame_y, frame_w, frame_h = frame
    if size is None or size[0] <= 0 or size[1] <= 0:
        # Không biết kích thước trang: dùng luôn khung slide. Vẫn đúng hơn hẳn
        # rect 300×150 và khớp fallback của frontend.
        return _round({"left": frame_x, "top": frame_y, "width": frame_w, "height": frame_h})
    page_w, page_h = size
    scale = min(frame_w / page_w, frame_h / page_h)
    width = page_w * scale
    height = page_h * scale
    return _round(
        {
            "left": frame_x + (frame_w - width) / 2,
            "top": frame_y + (frame_h - height) / 2,
            "width": width,
            "height": height,
        }
    )


def _build_plans(
    rows: list[asyncpg.Record], limit: int | None
) -> tuple[list[Plan], list[tuple[Any, str]]]:
    plans: list[Plan] = []
    skipped: list[tuple[Any, str]] = []
    page_cache: dict[str, list[PageSize] | None] = {}

    for row in rows:
        slide_rect = _json(row["slide_rect"], fallback={})
        elements = _json(row["elements"], fallback=[])
        if not transform_suspicious(slide_rect, elements, has_slide=True):
            continue
        if limit is not None and len(plans) >= limit:
            break

        frame = slide_frame_box(elements)
        if frame is None:
            skipped.append((row["id"], "thiếu khung slide trong elements"))
            continue

        asset_id = str(row["pdf_asset_id"]) if row["pdf_asset_id"] else ""
        if asset_id not in page_cache:
            page_cache[asset_id] = _load_page_sizes(row["object_key"])
        sizes = page_cache[asset_id]
        size: PageSize | None = None
        if sizes:
            page_index = max(0, int(row["page_number"] or 1) - 1)
            size = sizes[page_index] if page_index < len(sizes) else sizes[0]

        after = _fit(frame, size)
        note = "theo khung slide" if size is None else "theo trang PDF"
        plans.append(
            Plan(
                layout_id=row["id"],
                view_id=row["content_view_id"],
                layout_no=int(row["layout_no"]),
                lesson_id=row["lesson_id"],
                before=slide_rect or {},
                after=after,
                note=note,
            )
        )
    return plans, skipped


async def _apply(conn: asyncpg.Connection, plans: list[Plan]) -> int:
    lesson_ids = sorted({plan.lesson_id for plan in plans if plan.lesson_id})
    view_ids = sorted({plan.view_id for plan in plans if plan.view_id}, key=str)
    queued = 0
    async with conn.transaction():
        for plan in plans:
            await conn.execute(
                "UPDATE view_layouts SET slide_rect = $2::jsonb WHERE id = $1",
                plan.layout_id,
                json.dumps(plan.after),
            )
        # `analyze_lesson` chỉ tính lại view `pending` hoặc sai version, nên view
        # đã `ready` phải được đánh dấu pending, nếu không dữ liệu dẫn xuất
        # (`slide_x/y`, `aoi_label`, metrics) vẫn giữ kết quả map sai.
        await conn.execute(
            "UPDATE content_views SET analysis_status = 'pending' "
            "WHERE id = ANY($1::uuid[]) AND analysis_status != 'pending'",
            view_ids,
        )
        for lesson_id in lesson_ids:
            active = await conn.fetchval(
                "SELECT 1 FROM background_jobs "
                "WHERE lesson_id = $1 AND kind = 'analyze_lesson' "
                "AND status IN ('queued', 'processing') LIMIT 1",
                lesson_id,
            )
            if active:
                continue
            await conn.execute(
                "INSERT INTO background_jobs (lesson_id, kind, status, payload) "
                "VALUES ($1, 'analyze_lesson', 'queued', '{}'::jsonb)",
                lesson_id,
            )
            queued += 1
    return queued


async def _reanalyze_views(conn: asyncpg.Connection, view_ids: list[Any]) -> int:
    """Đánh dấu `pending` + enqueue `analyze_lesson` cho view chỉ định.

    Dùng khi layout đã được sửa ở lần chạy trước mà dữ liệu dẫn xuất vẫn giữ
    kết quả map sai (view ở trạng thái `ready` nên job phân tích bỏ qua).
    """
    rows = await conn.fetch(
        "SELECT DISTINCT ls.lesson_id FROM content_views cv "
        "JOIN learning_sessions ls ON ls.id = cv.session_id "
        "WHERE cv.id = ANY($1::uuid[])",
        view_ids,
    )
    lesson_ids = sorted({row["lesson_id"] for row in rows if row["lesson_id"]}, key=str)
    queued = 0
    async with conn.transaction():
        await conn.execute(
            "UPDATE content_views SET analysis_status = 'pending' "
            "WHERE id = ANY($1::uuid[]) AND analysis_status != 'pending'",
            view_ids,
        )
        for lesson_id in lesson_ids:
            active = await conn.fetchval(
                "SELECT 1 FROM background_jobs "
                "WHERE lesson_id = $1 AND kind = 'analyze_lesson' "
                "AND status IN ('queued', 'processing') LIMIT 1",
                lesson_id,
            )
            if active:
                continue
            await conn.execute(
                "INSERT INTO background_jobs (lesson_id, kind, status, payload) "
                "VALUES ($1, 'analyze_lesson', 'queued', '{}'::jsonb)",
                lesson_id,
            )
            queued += 1
    return queued


def _report(plans: list[Plan], skipped: list[tuple[Any, str]]) -> None:
    print(f"{'layout':38} {'no':>2}  {'trước':30} {'sau':30} ghi chú")
    for plan in plans:
        print(
            f"{str(plan.layout_id):38} {plan.layout_no:>2}  "
            f"{_fmt(plan.before):30} {_fmt(plan.after):30} {plan.note}"
        )
    for layout_id, reason in skipped:
        print(f"{str(layout_id):38} {'-':>2}  {'-':30} {'-':30} bỏ qua: {reason}")


async def main() -> int:
    parser = argparse.ArgumentParser(description="Dựng lại slide_rect của view_layouts bị ghi sai.")
    parser.add_argument(
        "--apply",
        action="store_true",
        help="ghi thay đổi vào DB (mặc định chỉ dry-run)",
    )
    parser.add_argument(
        "--confirm-repair-layouts",
        action="store_true",
        help="bắt buộc đi kèm --apply",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        help="chỉ sửa tối đa N layout (mặc định không giới hạn)",
    )
    parser.add_argument(
        "--reanalyze-view",
        action="append",
        default=[],
        metavar="UUID",
        help=(
            "đánh dấu content view đã sửa ở lần chạy trước là pending và "
            "enqueue analyze_lesson (lặp lại được)"
        ),
    )
    args = parser.parse_args()
    if args.apply and not args.confirm_repair_layouts:
        print(
            "Từ chối ghi: thêm --confirm-repair-layouts để xác nhận.",
            file=sys.stderr,
        )
        return 2

    dsn = os.environ["DATABASE_URL"].replace("postgresql+asyncpg://", "postgresql://")
    conn = await asyncpg.connect(dsn)
    try:
        if args.reanalyze_view:
            if args.apply:
                requeued = await _reanalyze_views(conn, args.reanalyze_view)
                print(
                    f"[layout-repair] đánh dấu pending "
                    f"{len(args.reanalyze_view)} view, enqueue {requeued} analyze_lesson"
                )
            else:
                print(
                    f"[layout-repair] dry-run: sẽ đánh dấu pending "
                    f"{len(args.reanalyze_view)} view để phân tích lại"
                )

        rows = await conn.fetch(QUERY)
        plans, skipped = _build_plans(rows, args.limit)
        print(
            f"[layout-repair] quét {len(rows)} layout, "
            f"{len(plans) + len(skipped)} đáng ngờ, {len(plans)} sửa được"
        )
        if plans or skipped:
            _report(plans, skipped)

        if not plans:
            print("[layout-repair] không có gì để sửa")
            return 0
        if not args.apply:
            print("[layout-repair] dry-run: chưa ghi gì vào DB")
            return 0

        queued = await _apply(conn, plans)
        print(f"[layout-repair] đã sửa {len(plans)} layout, enqueue {queued} analyze_lesson")
        return 0
    finally:
        await conn.close()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
