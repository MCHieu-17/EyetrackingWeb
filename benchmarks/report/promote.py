#!/usr/bin/env python3
"""Lưu artifact đã xác minh của một benchmark đầy đủ."""

from __future__ import annotations

import argparse
import copy
import json
import re
import shutil
import tempfile
from pathlib import Path

from summarize import summarize

ARTIFACTS = (
    "meta.json",
    "env/docker.txt",
    "backend/k6/*.summary.json",
    "backend/explain/*.txt",
    "backend/pg_stat_statements/query-*_top_queries.csv",
    "backend/*_probe.json",
    "frontend/lighthouse-summary.json",
    "frontend/bundle-size.json",
    "frontend/reader-paint.json",
    "frontend/gaze-capture.json",
    "gaze/stage-latency.json",
    "gaze/ws-load*.json",
    "chatbot/retrieval.json",
)
FIXTURE_KEYS = ("counts", "pdf_sha256", "scale")


def promote(run: Path, baseline_dir: Path) -> Path:
    summary = summarize(run, require_full=True)
    if summary["issues"] or summary["completed_repeats"] != 3:
        raise ValueError(f"Baseline yêu cầu 3 lượt đầy đủ: {summary['issues']}")
    config = summary["metadata"]
    if config["quick"] or config["scale"] != "baseline" or config["profile"] != "single":
        raise ValueError("Baseline yêu cầu profile single, scale baseline, chế độ full")
    if config.get("reused_dataset") or config.get("reused_build"):
        raise ValueError("Baseline yêu cầu build và seed từ mã nguồn hiện tại")
    if not config["git"].get("source_sha256"):
        raise ValueError("Thiếu dấu vân tay mã nguồn")
    created = re.sub(r"[-:]", "", config["created_at"][:19]) + "Z"
    destination = baseline_dir / f"{created}-baseline"
    if destination.exists():
        raise ValueError(f"Baseline đã tồn tại: {destination}")

    with tempfile.TemporaryDirectory(prefix=".candidate-", dir=baseline_dir) as tmp:
        staged = Path(tmp) / destination.name
        staged.mkdir()
        for repeat in sorted(run.glob("repeat-*")):
            output = staged / repeat.name
            output.mkdir()
            for pattern in ARTIFACTS:
                for source in sorted(repeat.glob(pattern)):
                    target = output / source.relative_to(repeat)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    if not source.is_symlink():
                        shutil.copyfile(source, target)
            fixtures = json.loads((repeat / "fixtures.json").read_text())
            (output / "fixtures.json").write_text(
                json.dumps({key: fixtures[key] for key in FIXTURE_KEYS}, indent=2) + "\n"
            )
        # Metadata/tổng hợp có thể dùng trực tiếp với compare.py.
        sanitized = copy.deepcopy(summary)
        for section in ("query_backend", "query_chatbot"):
            for row in sanitized["chatbot"][section]:
                row.pop("records_sample", None)
                row.pop("errors", None)
        (staged / "summary.json").write_text(json.dumps(sanitized, ensure_ascii=False, indent=2) + "\n")
        shutil.copyfile(run / "summary.md", staged / "summary.md")
        (staged / "meta.json").write_text(json.dumps(sanitized["metadata"], indent=2) + "\n")
        staged.rename(destination)
    return destination


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    run = args.run_dir.resolve()
    if run.parent != root / "results":
        parser.error("Chọn một run trong benchmarks/results/")
    try:
        print(promote(run, root / "baseline"))
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
