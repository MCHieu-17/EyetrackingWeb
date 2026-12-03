#!/usr/bin/env python3
"""Đo từ WebSocket inference đến gaze-batches và replay qua nginx benchmark."""

from __future__ import annotations

import argparse
import asyncio
import json
import time
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from uuid import uuid4

import cv2
from ws_load import _delete, _post, create_ready_session, health, pct, run_client


def capture_sample(frame: dict) -> dict | None:
    status = frame["status"]
    if status not in ("ok", "no_face", "offscreen", "error"):
        return None
    return {
        "sequence": frame["sequence"],
        "eventTime": frame["eventTime"],
        "status": status,
        "viewportX": frame.get("x") if status == "ok" else None,
        "viewportY": frame.get("y") if status == "ok" else None,
    }


async def record_client(
    base, jpeg, fps, duration, layout_no, sid, gaze_token, target, token, teacher
):
    presentation = target["presentation_id"]
    layout_id = str(uuid4())
    layout = {
        "id": layout_id,
        "layoutNo": layout_no,
        "imageTransform": {"left": 0.1, "top": 0.1, "width": 0.8, "height": 0.8},
        "rects": [
            {
                "code": "slide",
                "xMin": 0.1,
                "yMin": 0.1,
                "xMax": 0.9,
                "yMax": 0.9,
            }
        ],
    }
    sample_buffer = []
    batches = asyncio.Queue()
    stored = duplicate = received = 0
    delivery_ms = []
    affinity = f"gaze_affinity=bench-capture-{target['token_index']}"

    def post_batch(url, body):
        request = Request(
            url,
            data=json.dumps(body).encode(),
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
                "Cookie": affinity,
            },
            method="POST",
        )
        with urlopen(request, timeout=30) as response:
            return json.load(response)

    def on_result(frame):
        sample = capture_sample(frame)
        if sample:
            sample_buffer.append(sample)
        if len(sample_buffer) >= round(fps * 1.5):
            batches.put_nowait(sample_buffer[:])
            sample_buffer.clear()

    async def send_batches():
        nonlocal stored, duplicate, received
        while (samples := await batches.get()) is not None:
            url = f"{base}/api/learning-sessions/{target['session_id']}/gaze-batches"
            body = {
                "batchId": str(uuid4()),
                "presentationId": presentation,
                "layoutId": layout_id,
                "layouts": [layout],
                "sequenceStart": samples[0]["sequence"],
                "sequenceEnd": samples[-1]["sequence"],
                "samples": samples,
            }
            started = time.perf_counter()
            ack = await asyncio.to_thread(post_batch, url, body)
            delivery_ms.append((time.perf_counter() - started) * 1000)
            received += len(samples)
            stored += ack["stored"]
            duplicate += ack["duplicate"]

    ws_url = base.replace("http://", "ws://").replace("https://", "wss://") + "/gaze"
    async with asyncio.TaskGroup() as group:
        group.create_task(send_batches())
        ws_result = await run_client(
            ws_url,
            sid,
            jpeg,
            fps,
            duration,
            gaze_token,
            presentation_id=presentation,
            on_result=on_result,
        )
        if sample_buffer:
            batches.put_nowait(sample_buffer)
        batches.put_nowait(None)

    def read_samples():
        url = f"{base}/api/teacher/visits/{target['visit_id']}/samples"
        params = {"contentViewId": presentation, "limit": 5000}
        recorded = []
        while True:
            request = Request(
                f"{url}?{urlencode(params)}", headers={"Authorization": f"Bearer {teacher}"}
            )
            with urlopen(request, timeout=30) as response:
                page = json.load(response)
            recorded.extend(sample for sample in page["samples"] if sample["layoutId"] == layout_id)
            cursor = page["nextCursor"]
            if cursor is None:
                return recorded
            params.update(afterTime=cursor["afterTime"], afterId=cursor["afterId"])

    recorded = await asyncio.to_thread(read_samples)
    ok_rows = sum(sample["status"] == "ok" for sample in recorded)
    rtt = ws_result.pop("rtts_ms")
    return {
        **ws_result,
        "presentation_id": presentation,
        "layout_id": layout_id,
        "ok_samples_per_second": round(ok_rows / duration, 2),
        "ok_samples": ok_rows,
        "batch_samples": received,
        "ack_stored": stored,
        "ack_duplicate": duplicate,
        "read_back": len(recorded),
        "write_p95_ms": pct(delivery_ms, 0.95),
        "ws_p95_ms": pct(rtt, 0.95),
        "passed": ok_rows >= 0.8 * fps * duration and received == stored == len(recorded),
    }


async def run(args):
    image = cv2.imread(args.image)
    height, width = image.shape[:2]
    image = cv2.resize(image, (480, round(height * 480 / width)), interpolation=cv2.INTER_AREA)
    success, jpeg = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 78])
    if not success:
        raise RuntimeError("Không encode được fixture")
    tokens = json.loads(Path(args.tokens).read_text())
    fixtures = json.loads(Path(args.fixtures).read_text())
    targets = fixtures["gaze_targets"]
    scenarios = []
    base = args.url.rstrip("/")
    gaze = base + "/gaze"
    course = tokens["ids"]["core_course_id"]
    for layout_no, count in enumerate(map(int, args.clients.split(",")), start=args.layout_no):
        if not 1 <= count <= len(targets):
            raise ValueError("Fixture thiếu tài khoản")
        ready = []
        try:
            for index, target in enumerate(targets[:count]):
                secondary = index - args.shared_ip_clients
                client_base = (
                    args.other_url[secondary].rstrip("/")
                    if 0 <= secondary < len(args.other_url)
                    else base
                )
                student = tokens["students"][target["token_index"]]["token"]
                gaze_token = _post(f"{args.backend}/api/courses/{course}/gaze-token", student)[
                    "token"
                ]
                sid = create_ready_session(f"{client_base}/gaze", jpeg.tobytes(), gaze_token)
                ready.append((client_base, sid, gaze_token, target, student))
            before = health(gaze)
            clients = await asyncio.gather(
                *(
                    record_client(
                        client_base,
                        jpeg.tobytes(),
                        args.fps,
                        args.seconds,
                        layout_no,
                        *client,
                        tokens["teacher"]["token"],
                    )
                    for client_base, *client in ready
                )
            )
        finally:
            for client_base, sid, token, *_ in ready:
                _delete(f"{client_base}/gaze/session/{sid}", token)
        scenarios.append(
            {
                "sessions": count,
                "clients_by_route": {
                    route: sum(client[0] == route for client in ready)
                    for route in dict.fromkeys(client[0] for client in ready)
                },
                "duration_s": args.seconds,
                "fps_target": args.fps,
                "clients": clients,
                "health_before": before,
                "health_after": health(gaze),
            }
        )
        print(
            f"Cổng nginx: {count} phiên, {sum(client['passed'] for client in clients)} đạt",
            flush=True,
        )
        Path(args.out).write_text(json.dumps({"scenarios": scenarios}, indent=2) + "\n")
    return all(client["passed"] for scenario in scenarios for client in scenario["clients"])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://nginx")
    parser.add_argument("--backend", default="http://backend:8001")
    parser.add_argument("--other-url", action="append", default=[])
    parser.add_argument("--shared-ip-clients", type=int, default=8)
    parser.add_argument("--image", default="/fixtures/face_sample.jpg")
    parser.add_argument("--tokens", required=True)
    parser.add_argument("--fixtures", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--clients", default="1,8,10")
    parser.add_argument("--seconds", type=float, default=60)
    parser.add_argument("--fps", type=float, default=15)
    parser.add_argument("--layout-no", type=int, default=1)
    args = parser.parse_args()
    if args.seconds <= 0 or not 1 <= args.fps <= 60:
        parser.error("--seconds phải dương và --fps nằm trong 1..60")
    return 0 if asyncio.run(run(args)) else 1


if __name__ == "__main__":
    raise SystemExit(main())
