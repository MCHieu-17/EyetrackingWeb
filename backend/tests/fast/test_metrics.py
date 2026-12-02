"""Khóa pipeline gaze → slide/AOI/metrics qua worker thật."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest

from app.services import metrics
from tests.conftest import fetch_all, fetch_one
from tests.support.scenario import build_lesson_gaze
from tests.support.workers import run_analysis

pytestmark = pytest.mark.fast


@pytest.mark.parametrize("chunk_size", [metrics.SAMPLE_CHUNK_SIZE, 1])
async def test_metrics_slide_mapping_labels_heatmap_and_dwell(
    client_factory,
    monkeypatch,
    chunk_size,
):
    monkeypatch.setattr(metrics, "SAMPLE_CHUNK_SIZE", chunk_size)
    teacher_client = await client_factory()
    student_client = await client_factory()
    data = await build_lesson_gaze(
        teacher_client=teacher_client, student_client=student_client
    )
    view = await fetch_one(
        "SELECT * FROM content_views WHERE id = :id",
        {"id": data["presentation_id"]},
    )
    assert view["analysis_status"] == "ready"
    assert view["analysis_version"] == "gaze-metrics-v8"
    assert view["gaze_count"] == 3
    assert view["on_slide_gaze_count"] == 2
    assert view["tracked_duration_ms"] == 200
    assert view["fixation_count"] == 0
    assert len(view["heatmap_grid"]) == 24
    assert all(len(row) == 24 for row in view["heatmap_grid"])
    assert view["heatmap_grid"][4][4] == 1
    assert view["heatmap_grid"][15][15] == 1
    assert sum(sum(row) for row in view["heatmap_grid"]) == 2

    labels = {
        row["sequence"]: row["aoi_label"]
        for row in await fetch_all(
            "SELECT sequence, aoi_label FROM gaze_samples "
            "WHERE content_view_id = :id ORDER BY sequence",
            {"id": data["presentation_id"]},
        )
    }
    assert labels == {
        0: "SLIDE_AOI_CUSTOM",
        1: "SLIDE_AOI_TEXT2",
        2: "Header",
    }
    stats = view["aoi_stats"]
    assert stats["SLIDE_AOI_CUSTOM"] == {"ms": 0, "samples": 1}
    assert stats["SLIDE_AOI_TEXT2"] == {"ms": 100, "samples": 1}
    assert stats["Header"] == {"ms": 100, "samples": 1}


async def test_metrics_missing_layout_marks_quality_flag(client_factory):
    teacher_client = await client_factory()
    student_client = await client_factory()
    data = await build_lesson_gaze(
        teacher_client=teacher_client,
        student_client=student_client,
        with_layout=False,
        with_slide_aois=False,
    )
    view = await fetch_one(
        "SELECT * FROM content_views WHERE id = :id",
        {"id": data["presentation_id"]},
    )
    assert view["on_slide_gaze_count"] == 0
    assert view["tracked_duration_ms"] == 200
    samples = await fetch_all(
        "SELECT slide_x, slide_y, aoi_label, quality_flags FROM gaze_samples "
        "WHERE content_view_id = :id ORDER BY sequence",
        {"id": data["presentation_id"]},
    )
    assert all(sample["slide_x"] is None and sample["slide_y"] is None for sample in samples)
    assert all(sample["aoi_label"] == "UI_NO_LABEL" for sample in samples)
    assert all(sample["quality_flags"]["layout_missing"] is True for sample in samples)


async def test_resize_retry_and_aoi_rebuild_keep_raw_gaze_and_replay_order(client_factory):
    teacher = await client_factory()
    student = await client_factory()
    data = await build_lesson_gaze(teacher_client=teacher, student_client=student)
    view_id = data["presentation_id"]
    layout_id = str(uuid.uuid4())
    batch_url = f"/api/learning-sessions/{data['session_id']}/gaze-batches"
    body = {
        "batchId": str(uuid.uuid4()),
        "presentationId": view_id,
        "layoutId": layout_id,
        "layouts": [{
            "id": layout_id,
            "layoutNo": 2,
            "imageTransform": {"left": 0.25, "top": 0.25, "width": 0.5, "height": 0.5},
            "rects": [],
        }],
        "sequenceStart": 3,
        "sequenceEnd": 3,
        "samples": [{
            "sequence": 3,
            "eventTime": (datetime.now(UTC) + timedelta(seconds=1)).isoformat(),
            "viewportX": 0.5,
            "viewportY": 0.5,
            "status": "ok",
        }],
    }
    first = await student.post(batch_url, json=body)
    assert first.status_code == 200, first.text
    assert (first.json()["stored"], first.json()["duplicate"]) == (1, 0)
    retry = await student.post(batch_url, json=body)
    assert retry.status_code == 200, retry.text
    assert (retry.json()["stored"], retry.json()["duplicate"]) == (0, 1)
    await run_analysis()

    params = {"id": view_id}
    raw_sql = (
        "SELECT id, sequence, layout_id, viewport_x, viewport_y FROM gaze_samples "
        "WHERE content_view_id = :id ORDER BY sequence"
    )
    raw = await fetch_all(raw_sql, params)
    assert [row["sequence"] for row in raw] == [0, 1, 2, 3]
    assert str(raw[-1]["layout_id"]) == layout_id
    assert (raw[-1]["viewport_x"], raw[-1]["viewport_y"]) == (0.5, 0.5)

    edited = await teacher.put(f"/api/aois/slides/{data['slide_id']}", json={"definitions": []})
    assert edited.status_code == 200, edited.text
    heatmap_url = f"/teacher/courses/{data['ids']['course_id']}/analytics/heatmap"
    heatmap_body = {"slideId": data["slide_id"]}
    stale = await teacher.post(heatmap_url, json=heatmap_body)
    assert stale.status_code == 200, stale.text
    assert stale.json()["staleViewCount"] == 1
    assert stale.json()["analyzedViewCount"] == 0

    await run_analysis()
    fresh = await teacher.post(heatmap_url, json=heatmap_body)
    assert fresh.status_code == 200, fresh.text
    heatmap = fresh.json()
    assert heatmap["staleViewCount"] == 0
    assert heatmap["analyzedViewCount"] == 1
    assert [len(row) for row in heatmap["grid"]] == [24] * 24
    assert sum(map(sum, heatmap["grid"])) == 3
    assert await fetch_all(raw_sql, params) == raw

    samples_url = f"/teacher/visits/{data['visit_id']}/samples"
    query = {"contentViewId": view_id, "limit": 2}
    first_page = await teacher.get(samples_url, params=query)
    assert first_page.status_code == 200, first_page.text
    page = first_page.json()
    last_page = await teacher.get(samples_url, params={**query, **page["nextCursor"]})
    assert last_page.status_code == 200, last_page.text
    assert last_page.json()["nextCursor"] is None
    samples = page["samples"] + last_page.json()["samples"]
    assert [sample["id"] for sample in samples] == [row["id"] for row in raw]
    assert [sample["aoiLabel"] for sample in samples] == [
        "SLIDE_NO_LABEL", "SLIDE_NO_LABEL", "Header", "SLIDE_NO_LABEL"
    ]
    assert samples[-1]["slideX"] == pytest.approx(0.5)
    assert samples[-1]["slideY"] == pytest.approx(0.5)
