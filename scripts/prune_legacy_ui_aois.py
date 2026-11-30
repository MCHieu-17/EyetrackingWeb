#!/usr/bin/env python3
"""Xoá AOI giao diện legacy có rect tuyệt đối (không selector/anchor).

Lỗi gốc: trước khi reader có `view_layouts.elements`, một số AOI UI được lưu
bằng rect tuyệt đối trong hệ viewport (`pdf`, `sidebar`, `topbar`...). Reader
hiện tại không còn phần tử nào ánh xạ tới các rect đó, nhưng
`aoi_regions.rects_for()` cũ vẫn trả chúng cho mọi layout nên:

- replay vẽ khung to đè lên slide (`Vùng tài liệu`, `Thanh trên`, `Mục lục`);
- `ui_aoi_label()` gán nhãn UI sai cho sample (4.338 sample ở DB dev);
- `save_ui_aois` từ chối autosave vì geometry thiếu selector/anchor.

Script xoá đúng các row UI AOI không có `selector`/`anchor` (không phải
container, không phải `no_label`), đánh dấu `pending` các content view có
sample mang nhãn của chúng rồi enqueue `analyze_lesson` để tính lại
`aoi_label`, `aoi_stats`, metrics. Không đụng gaze thô, slide AOI hay layout.

Chạy trong container backend (cần `DATABASE_URL`):

    # dry-run (mặc định, không đổi gì)
    docker compose run --rm --no-deps --user root \\
        -v "$PWD/scripts:/scripts:ro" \\
        --entrypoint python backend /scripts/prune_legacy_ui_aois.py

    # áp dụng thật
    docker compose run --rm --no-deps --user root \\
        -v "$PWD/scripts:/scripts:ro" \\
        --entrypoint python backend /scripts/prune_legacy_ui_aois.py \\
        --apply --confirm-prune-ui-aois
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from dataclasses import dataclass
from typing import Any

import asyncpg

UI_SCHEMA = "reader-v1"

AOI_QUERY = """
SELECT id, code, name, geometry, is_active
FROM aois
WHERE ui_schema = $1
  AND NOT is_container
  AND code <> 'no_label'
ORDER BY code
"""

VIEWS_QUERY = """
SELECT DISTINCT cv.id AS view_id, ls.lesson_id
FROM gaze_samples gs
JOIN content_views cv ON cv.id = gs.content_view_id
JOIN learning_sessions ls ON ls.id = cv.session_id
WHERE gs.aoi_label = ANY($1::text[])
"""


@dataclass
class LegacyAoi:
    id: Any
    code: str
    name: str
    geometry: dict
    is_active: bool


def _json(value: Any) -> dict:
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except ValueError:
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return value if isinstance(value, dict) else {}


def is_legacy(geometry: dict) -> bool:
    """AOI UI không có selector/anchor thì không thể suy ra vùng từ snapshot."""
    if str(geometry.get("anchor") or "").strip():
        return False
    return not str(geometry.get("selector") or "").strip()


async def _apply(
    conn: asyncpg.Connection,
    legacy: list[LegacyAoi],
    views: list[asyncpg.Record],
) -> int:
    aoi_ids = [row.id for row in legacy]
    view_ids = sorted({row["view_id"] for row in views}, key=str)
    lesson_ids = sorted({row["lesson_id"] for row in views if row["lesson_id"]}, key=str)
    queued = 0
    async with conn.transaction():
        await conn.execute("DELETE FROM aois WHERE id = ANY($1::uuid[])", aoi_ids)
        if view_ids:
            # View đã `ready` phải chuyển `pending`, nếu không `analyze_lesson`
            # bỏ qua và `aoi_label`/`aoi_stats` giữ nhãn từ rect legacy.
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


async def main() -> int:
    parser = argparse.ArgumentParser(
        description="Xoá AOI UI legacy thiếu selector/anchor."
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="ghi thay đổi vào DB (mặc định chỉ dry-run)",
    )
    parser.add_argument(
        "--confirm-prune-ui-aois",
        action="store_true",
        help="bắt buộc đi kèm --apply",
    )
    args = parser.parse_args()
    if args.apply and not args.confirm_prune_ui_aois:
        print(
            "Từ chối ghi: thêm --confirm-prune-ui-aois để xác nhận.",
            file=sys.stderr,
        )
        return 2

    dsn = os.environ["DATABASE_URL"].replace("postgresql+asyncpg://", "postgresql://")
    conn = await asyncpg.connect(dsn)
    try:
        rows = await conn.fetch(AOI_QUERY, UI_SCHEMA)
        legacy = [
            LegacyAoi(
                id=row["id"],
                code=row["code"],
                name=row["name"],
                geometry=_json(row["geometry"]),
                is_active=row["is_active"],
            )
            for row in rows
            if is_legacy(_json(row["geometry"]))
        ]
        print(
            f"[aoi-prune] quét {len(rows)} AOI UI ({UI_SCHEMA}), "
            f"{len(legacy)} legacy thiếu selector/anchor"
        )

        views: list[asyncpg.Record] = []
        if legacy:
            names = sorted({item.name for item in legacy})
            views = await conn.fetch(VIEWS_QUERY, names)
            print(f"{'code':20} {'name':22} {'active':6} geometry")
            for item in legacy:
                print(
                    f"{item.code:20} {item.name:22} "
                    f"{str(item.is_active):6} {json.dumps(item.geometry, ensure_ascii=False)}"
                )
            print(
                f"[aoi-prune] {len(views)} content view / "
                f"{len({row['lesson_id'] for row in views})} bài sẽ phân tích lại"
            )

        if not legacy:
            print("[aoi-prune] không có AOI UI legacy")
            return 0
        if not args.apply:
            print("[aoi-prune] dry-run: chưa ghi gì vào DB")
            return 0

        queued = await _apply(conn, legacy, views)
        print(
            f"[aoi-prune] đã xoá {len(legacy)} AOI UI, "
            f"đánh dấu pending {len({row['view_id'] for row in views})} view, "
            f"enqueue {queued} analyze_lesson"
        )
        return 0
    finally:
        await conn.close()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
