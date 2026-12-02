"""Stable metric identifiers for benchmark reports."""

from __future__ import annotations

import math
from statistics import median

ROW_KEYS = ("scenario", "sessions", "concurrency")


def flatten(value, key=""):
    if isinstance(value, dict):
        for name, item in value.items():
            if name not in {"records_sample", "health_before", "health_after", "fixtures"}:
                yield from flatten(item, f"{key}.{name}" if key else name)
    elif isinstance(value, list):
        for row in value:
            if not isinstance(row, dict):
                continue
            identity = next((name for name in ROW_KEYS if name in row), None)
            if identity:
                fields = {name: item for name, item in row.items() if name != identity}
                yield from flatten(fields, f"{key}[{identity}={row[identity]}]")
    elif type(value) in (int, float) and math.isfinite(value):
        yield key, value


def aggregate(repeats):
    samples = {}
    for repeat in repeats:
        for key, value in flatten(repeat):
            samples.setdefault(key, []).append(value)
    return {
        key: {"median": median(values), "min": min(values), "max": max(values), "n": len(values)}
        for key, values in sorted(samples.items())
    }


def differences(baseline, after):
    missing = sorted(baseline.keys() ^ after.keys())
    changed = {
        key: (baseline.get(key), after.get(key))
        for key in sorted(baseline.keys() | after.keys())
        if baseline.get(key) != after.get(key)
    }
    return missing, changed
