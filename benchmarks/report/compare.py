#!/usr/bin/env python3
"""So sánh metric theo tên kịch bản, mức tải và cấu hình đo."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from metrics import aggregate, differences


def report(base, after, base_label, after_label):
    base_metrics = base.get("metrics") or aggregate([base])
    after_metrics = after.get("metrics") or aggregate([after])
    missing, _ = differences(base_metrics, after_metrics)
    _, config_changes = differences(base.get("configuration", {}), after.get("configuration", {}))
    issues = [
        *(f"Baseline: {issue}" for issue in base.get("issues", [])),
        *(f"After: {issue}" for issue in after.get("issues", [])),
    ]
    if not base.get("configuration") or not after.get("configuration"):
        issues.append("Thiếu cấu hình của ít nhất một run; chưa xác nhận được khả năng đối chiếu.")
    if base.get("completed_repeats") != after.get("completed_repeats"):
        issues.append("Số lượt đo hoàn thành khác nhau.")
    common = sorted(base_metrics.keys() & after_metrics.keys())
    if not common:
        issues.append("Không có metric chung.")

    lines = [
        "# So sánh benchmark", "", f"- Baseline: `{base_label}`",
        f"- After: `{after_label}`", "",
    ]
    for key, (before, current) in config_changes.items():
        issues.append(f"Cấu hình {key} khác nhau: {before!r} → {current!r}")
    if issues or missing:
        lines += ["## Điều kiện so sánh", ""]
        lines += [f"- {issue}" for issue in issues]
        for key in missing:
            side = "baseline" if key not in base_metrics else "after"
            lines.append(f"- Thiếu `{key}` ở {side}.")
        lines.append("")

    lines += [
        "| Metric | Baseline median [min–max], n | After median [min–max], n | Δ tuyệt đối | Δ % |",
        "|---|---:|---:|---:|---:|",
    ]
    for key in common:
        before = base_metrics[key]
        current = after_metrics[key]

        def fmt(record):
            return f"{record['median']:.4g} [{record['min']:.4g}–{record['max']:.4g}], {record['n']}"

        delta = current["median"] - before["median"]
        pct = f"{delta / abs(before['median']):+.2%}" if before["median"] else "—"
        if config_changes:
            pct = "—"
        absolute = "—" if config_changes else f"{delta:+.4g}"
        escaped = key.replace("|", "\\|")
        lines.append(f"| `{escaped}` | {fmt(before)} | {fmt(current)} | {absolute} | {pct} |")
    return "\n".join(lines) + "\n", bool(issues or missing)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", required=True, type=Path)
    parser.add_argument("--after", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()

    baseline = json.loads((args.baseline / "summary.json").read_text())
    after = json.loads((args.after / "summary.json").read_text())
    markdown, incomplete = report(baseline, after, args.baseline, args.after)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(markdown)
    print(f"wrote {args.out}")
    return int(incomplete)


if __name__ == "__main__":
    raise SystemExit(main())
