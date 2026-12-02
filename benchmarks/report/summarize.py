#!/usr/bin/env python3
"""Tổng hợp artifact của một run thành summary.json/summary.md."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from metrics import aggregate

GAZE_STATUSES = ("ok", "no_face", "invalid_image", "stale", "overloaded", "error")


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, KeyError, IndexError):
        return None


def metric_values(data: dict, name: str) -> dict:
    metric = (data.get("metrics") or {}).get(name) or {}
    return metric.get("values") or {}


def collect_k6(run: Path) -> list[dict]:
    out = []
    for path in sorted((run / "backend/k6").glob("*.summary.json")):
        if path.name.startswith("test-") or path.name.startswith("qcount-"):
            continue
        data = read_json(path)
        if not data:
            continue
        duration = metric_values(data, "http_req_duration")
        failed = metric_values(data, "http_req_failed")
        reqs = metric_values(data, "http_reqs")
        out.append(
            {
                "file": path.name,
                "scenario": path.stem.replace(".summary", ""),
                "p50": duration.get("p(50)", duration.get("med")),
                "p95": duration.get("p(95)"),
                "p99": duration.get("p(99)"),
                "avg": duration.get("avg"),
                "rps": reqs.get("rate"),
                "error_rate": failed.get("rate"),
                "count": reqs.get("count"),
                "check_rate": metric_values(data, "checks").get("rate"),
            }
        )
    return out


def collect_query_counts(run: Path) -> dict:
    import csv

    out = {}
    for path in sorted((run / "backend/pg_stat_statements").glob("query-*_top_queries.csv")):
        name = path.name.removeprefix("query-").removesuffix("_top_queries.csv")
        try:
            with path.open(encoding="utf-8") as fh:
                rows = list(csv.DictReader(fh))
            calls = sum(
                int(row["calls"]) for row in rows
                if row["query"].strip().split(maxsplit=1)[0].upper()
                in {"SELECT", "WITH", "INSERT", "UPDATE", "DELETE"}
            )
            k6 = read_json(run / f"backend/k6/qcount-{name}.summary.json") or {}
            requests = metric_values(k6, "http_reqs").get("count")
            if not requests:
                continue
            out[name] = {
                "queries_total": calls,
                "requests": requests,
                "queries_per_request": round(calls / requests, 2),
            }
        except (OSError, ValueError, KeyError, IndexError):
            continue
    return out


def collect_gaze(run: Path) -> dict:
    stage = read_json(run / "gaze/stage-latency.json") or {}
    ws = read_json(run / "gaze/ws-load.json") or {}
    client = read_json(run / "gaze/ws-load-client.json") or {}
    stages = {}
    for image, data in (stage.get("images") or {}).items():
        stages[image] = data.get("stages_ms") or {}
    return {
        "device": stage.get("device"),
        "precision": stage.get("precision"),
        "model": stage.get("model"),
        "vram_allocated_mib": stage.get("cuda_max_memory_allocated_mib"),
        "rss_kib": stage.get("max_rss_kib"),
        "stages_ms": stages,
        "client_frame_bytes": client.get("frame_bytes"),
        "ws_client": collect_ws_levels(client),
        "ws": collect_ws_levels(ws),
    }


def collect_ws_levels(data):
    return [
        {**row, "statuses": dict.fromkeys(GAZE_STATUSES, 0) | row["statuses"]}
        for row in data.get("scenarios") or []
    ]


def collect_chatbot(run: Path) -> dict:
    def q(name: str):
        data = read_json(run / f"chatbot/{name}.json") or {}
        return data.get("results") or []

    return {
        "query_chatbot": q("query-chatbot"),
        "query_backend": q("query-backend"),
        "components": read_json(run / "chatbot/components.json") or {},
        "components_all": read_json(run / "chatbot/components-all.json") or {},
        "ingest": read_json(run / "chatbot/ingest.json") or {},
        "retrieval": read_json(run / "chatbot/retrieval.json") or {},
    }


def collect_frontend(run: Path) -> dict:
    return {
        "bundle": read_json(run / "frontend/bundle-size.json") or {},
        "lighthouse": read_json(run / "frontend/lighthouse-summary.json") or {},
        "capture": read_json(run / "frontend/gaze-capture.json") or {},
        "reader_paint": read_json(run / "frontend/reader-paint.json") or {},
    }


def collect_auth(run: Path) -> dict:
    return read_json(run / "backend/auth_probe.json") or {}


def collect_redis(run: Path) -> dict:
    base = run / "backend/redis"
    return {
        "before": read_json(base / "before_summary.json") or {},
        "after": read_json(base / "after_summary.json") or {},
    }


def collect(run: Path) -> dict:
    return {
        "backend": {
            "k6": collect_k6(run),
            "query_counts": collect_query_counts(run),
            "auth": collect_auth(run),
            "analysis": read_json(run / "backend/analysis_probe.json") or {},
            "export": read_json(run / "backend/export_probe.json") or {},
            "maintenance": read_json(run / "backend/maintenance_probe.json") or {},
        },
        "gaze": collect_gaze(run),
        "chatbot": collect_chatbot(run),
        "frontend": collect_frontend(run),
        "redis": collect_redis(run),
    }


def validate(run, data, full):
    problems = []
    backend, gaze = data["backend"], data["gaze"]
    frontend, chat = data["frontend"], data["chatbot"]

    def check(valid, label):
        if not valid:
            problems.append(f"{run.name}: {label}")

    for row in backend["k6"]:
        check(
            row["count"] and row["p95"] is not None
            and row["error_rate"] == 0 and row["check_rate"] == 1,
            f"k6 {row['scenario']} thiếu số đo hoặc check thất bại",
        )
    if full:
        check((run / ".complete").is_file(), "lượt đo chưa hoàn tất")
        expected = set("""
          enrollments outline lesson_contents session_contents teacher_courses teacher_tree
          course_students course_visits visit_summary replay samples aoi_summary heatmap
          export_visit export_lesson publish quiz login health auth-me add-students-cold
          add-students-repeat gaze_batch gaze_batch_nginx
        """.split())
        check(expected <= {row["scenario"] for row in backend["k6"]}, "thiếu kịch bản k6")
        check(len(backend["query_counts"]) == 9, "thiếu query-count")
        for file in (Path(__file__).resolve().parents[1] / "backend/sql/explain").glob("*.sql"):
            plan = run / "backend/explain" / f"{file.stem}.txt"
            check(plan.is_file() and plan.stat().st_size > 0, f"thiếu EXPLAIN {file.stem}")
        analysis = backend["analysis"]
        export = backend["export"]
        maintenance = backend["maintenance"]
        check(backend["auth"].get("p95_ms") is not None, "thiếu probe auth")
        check(analysis.get("analysis_status") == "ready"
              and analysis.get("gaze_count") == analysis.get("samples"), "probe phân tích thiếu mẫu")
        check((export.get("concurrent_export") or {}).get("min_lines", 0) >= export.get("samples", 1),
              "probe export thiếu dòng")
        check(maintenance.get("deleted", 0) >= maintenance.get("old_samples", 1),
              "probe retention thiếu mẫu đã xử lý")

        lighthouse = frontend["lighthouse"]
        check(len(lighthouse) == 16 and all(
            row.get("runs", 0) > 0 and row.get("lcp") is not None for row in lighthouse.values()
        ), "thiếu Lighthouse desktop/mobile hoặc LCP")
        check((frontend["bundle"].get("static") or {}).get("gzip", 0) > 0, "thiếu bundle")
        check(frontend["reader_paint"].get("count") == 3, "thiếu reader paint")
        check((frontend["capture"].get("worker") or {}).get("p95") is not None, "thiếu capture")
        check(bool(gaze["stages_ms"]), "thiếu số đo stage gaze")
        for mode in ("ws", "ws_client"):
            check({row["sessions"] for row in gaze[mode]} == {1, 4, 8, 12, 16}
                  and all(row["sent"] > 0 and row["rtt_ms"]["p95"] is not None
                          for row in gaze[mode]), f"thiếu RTT gaze {mode}")

    for mode in ("query_backend", "query_chatbot"):
        rows = chat[mode]
        if full or rows:
            check(rows and all(row["error_rate"] == 0 and row["ttft_total_ms"].get("p95") is not None
                               and row["t_total_ms"].get("p95") is not None for row in rows),
                  f"thiếu hoặc lỗi SSE {mode}")
    if full or chat["ingest"]:
        ingest = chat["ingest"]
        check(ingest.get("processed", 0) > 0 and ingest.get("failed") == 0, "ingest thất bại")
    if full:
        check(chat["retrieval"].get("recall_at_k") is not None, "thiếu retrieval recall")
    return problems


def summarize(run, require_full):
    repeats = sorted(
        (folder for folder in run.glob("repeat-*") if folder.is_dir()),
        key=lambda folder: int(folder.name.removeprefix("repeat-")),
    ) or [run]
    issue_list, all_data, configurations, revisions = [], [], [], []
    for repeat in repeats:
        data = collect(repeat)
        meta = read_json(repeat / "meta.json") or {}
        fixtures = read_json(repeat / "fixtures.json") or {}
        config = dict(meta.get("configuration") or {})
        config["dataset"] = {key: fixtures.get(key) for key in ("counts", "pdf_sha256", "scale")}
        config["gaze"] = {key: data["gaze"][key] for key in ("device", "precision", "model")}
        configurations.append(config)
        revisions.append(meta.get("git"))
        all_data.append(data)
        issue_list.extend(validate(repeat, data, require_full))
    meta = read_json(repeats[0] / "meta.json") or {}
    expected = meta.get("repeats", 1)
    if len(repeats) != expected:
        issue_list.append(f"Số lượt đo {len(repeats)}/{expected}")
    if any(config != configurations[0] for config in configurations[1:]):
        issue_list.append("Cấu hình hoặc dataset khác nhau giữa các lượt đo.")
    if any(revision != revisions[0] for revision in revisions[1:]):
        issue_list.append("Mã nguồn thay đổi giữa các lượt đo.")
    if require_full and not configurations[0]["dataset"]["pdf_sha256"]:
        issue_list.append("Thiếu hash dataset.")
    return {
        "run": run.name,
        "completed_repeats": len(repeats),
        "full": require_full,
        "configuration": configurations[0],
        "metadata": meta,
        "metrics": aggregate(all_data),
        "issues": issue_list,
        **all_data[0],
    }


def write_summary(summary: dict, out: Path, md: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(summary, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
    lines = [f"# Benchmark — {summary['run']}", "", f"Số lượt đo: {summary['completed_repeats']}", ""]
    if summary["issues"]:
        lines += ["## Phép đo cần kiểm tra", ""]
        lines += [f"- {issue}" for issue in summary["issues"]] + [""]
    lines += ["| Metric | Median | Min | Max | n |", "|---|---:|---:|---:|---:|"]
    for key, metric in summary["metrics"].items():
        escaped = key.replace("|", "\\|")
        lines.append(
            f"| `{escaped}` | {metric['median']:.4g} | {metric['min']:.4g} | "
            f"{metric['max']:.4g} | {metric['n']} |"
        )
    md.parent.mkdir(parents=True, exist_ok=True)
    md.write_text("\n".join(lines) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", required=True, type=Path)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--md", type=Path)
    parser.add_argument("--require-full", action="store_true")
    args = parser.parse_args()
    run = args.run_dir.resolve()
    out = args.out or run / "summary.json"
    md = args.md or run / "summary.md"
    summary = summarize(run, args.require_full)
    write_summary(summary, out, md)
    print(f"wrote {out} and {md}")
    return int(bool(summary["issues"]))


if __name__ == "__main__":
    raise SystemExit(main())
