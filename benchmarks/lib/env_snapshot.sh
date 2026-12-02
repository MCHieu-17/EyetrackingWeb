#!/usr/bin/env bash
# Ghi snapshot môi trường vào <run-dir>/env/. Không ghi secret.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RUN_DIR="${1:?usage: env_snapshot.sh <run-dir>}"
OUT="$RUN_DIR/env"
mkdir -p "$OUT"
cd "$ROOT_DIR"

{
  date -u +'%Y-%m-%dT%H:%M:%SZ'
  uname -a
  printf '\n--- CPU ---\n'
  lscpu
  printf '\n--- scaling governor ---\n'
  cat /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor 2>/dev/null || true
} > "$OUT/cpu.txt" 2>&1

{
  free -h
  printf '\n--- meminfo ---\n'
  grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree|Dirty|Writeback):' /proc/meminfo
} > "$OUT/mem.txt"

{
  if command -v nvidia-smi >/dev/null 2>&1; then
    nvidia-smi -q
  else
    echo 'nvidia-smi not available'
  fi
} > "$OUT/gpu.txt" 2>&1

{
  docker version
  printf '\n--- compose ---\n'
  docker compose version
  printf '\n--- images ---\n'
  docker compose -p "${BENCH_PROJECT:-eyelearning-bench}" \
    --env-file "$ROOT_DIR/.env" \
    -f "$ROOT_DIR/docker-compose.yml" \
    -f "$ROOT_DIR/benchmarks/stack/docker-compose.bench.yml" images 2>/dev/null || true
  printf '\n--- disk ---\n'
  df -h
} > "$OUT/docker.txt" 2>&1

{
  git rev-parse HEAD 2>/dev/null || echo unknown
  git branch --show-current 2>/dev/null || echo unknown
  git status --porcelain 2>/dev/null || true
} > "$OUT/git.txt"

# Chỉ ghi tên + giá trị của các biến cấu hình quan trọng, che secret.
python3 - "$ROOT_DIR/.env" "$OUT/env.txt" <<'PY'
import sys
from pathlib import Path
src, dst = Path(sys.argv[1]), Path(sys.argv[2])
keys = {
    "POSTGRES_DB", "GAZE_FPS", "DEVICE", "UNIGAZE_MODEL",
    "INFERENCE_PRECISION", "WEB_CONCURRENCY", "DB_POOL_MIN", "DB_POOL_MAX",
    "DB_POOL_TIMEOUT", "DB_STATEMENT_TIMEOUT_MS", "WORKER_REPLICAS",
    "GAZE_REPLICAS", "FRONTEND_REPLICAS", "CONTENT_VIEW_MIN_DWELL_MS",
    "EMBEDDING_NAME", "EMBEDDING_DIM", "EMBEDDING_DEVICE",
    "EMBEDDING_LOCAL_FILES_ONLY", "EMBEDDING_MODEL_PATH", "LLM_MODEL",
    "VLM_MODEL", "LLM_ENABLE_THINKING", "ANSWER_MAX_TOKENS",
    "RAG_TOP_K", "RAG_BM25_CANDIDATES", "RAG_DENSE_CANDIDATES",
    "RAG_HYDE_CANDIDATES", "CHATBOT_MAX_CONCURRENT",
    "LLM_GENERATION_CONCURRENCY", "LLM_TOTAL_CONCURRENCY",
    "VLM_INGEST_CONCURRENCY", "CHATBOT_INGEST_BATCH_SIZE",
    "MAX_SLIDE_PAGES", "MAX_UPLOAD_BYTES",
}
secret_words = ("SECRET", "PASSWORD", "TOKEN", "KEY", "PASS")
out = []
for line in src.read_text(encoding="utf-8", errors="replace").splitlines():
    line = line.strip()
    if not line or line.startswith("#") or "=" not in line:
        continue
    key, value = line.split("=", 1)
    if key not in keys:
        continue
    if any(word in key.upper() for word in secret_words):
        value = "<redacted>"
    out.append(f"{key}={value}")
dst.write_text("\n".join(out) + "\n", encoding="utf-8")
PY

python3 - "$ROOT_DIR" "$OUT/../meta.json" <<'PY'
import hashlib, json, os, platform, subprocess, sys
from pathlib import Path
from urllib.parse import urlsplit
from datetime import datetime, timezone
root, target = sys.argv[1], sys.argv[2]

def git(*args):
    try:
        return subprocess.check_output(["git", *args], cwd=root, text=True,
                                       stderr=subprocess.DEVNULL).strip()
    except Exception:
        return ""

def fingerprint(paths):
    files = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", *paths],
        cwd=root,
    ).split(b"\0")
    digest = hashlib.sha256()
    for name in sorted(set(filter(None, files))):
        path = Path(root) / os.fsdecode(name)
        if path.is_file() and not path.is_symlink():
            digest.update(name + b"\0" + hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


bench_vars = [
    "BENCH_PROFILE", "BENCH_SCALE", "BENCH_QUICK", "BENCH_ONLY", "K6_IMAGE",
    "LIGHTHOUSE_RUNS", "BENCH_FIXTURE_PAGES", "BENCH_INGEST_SLIDES", "BENCH_INGEST_LIMIT",
    "BENCH_SCREENSHOTS", "BENCH_BASE_URL",
    "WORKER_REPLICAS", "GAZE_REPLICAS", "FRONTEND_REPLICAS",
]
allowed_env = {
    "backend": ("WEB_CONCURRENCY", "DB_POOL_MIN", "DB_POOL_MAX", "GAZE_FPS"),
    "gaze": ("DEVICE", "UNIGAZE_MODEL", "INFERENCE_PRECISION", "GAZE_FPS", "ENABLE_BATCHING"),
    "chatbot": (
        "EMBEDDING_NAME", "EMBEDDING_HF_REPO", "EMBEDDING_DIM", "EMBEDDING_DEVICE",
        "LLM_MODEL", "VLM_MODEL", "LLM_ENABLE_THINKING", "ANSWER_MAX_TOKENS", "RAG_TOP_K",
        "RAG_SCORE_THRESHOLD", "CHATBOT_MAX_CONCURRENT", "LLM_TOTAL_CONCURRENCY",
    ),
}
compose = [
    "docker", "compose", "-p", os.environ.get("BENCH_PROJECT", "eyelearning-bench"),
    "--env-file", ".env", "-f", "docker-compose.yml", "-f", "benchmarks/stack/docker-compose.bench.yml",
]
services = json.loads(subprocess.check_output([*compose, "config", "--format", "json"], cwd=root))["services"]
settings = {}
for service, keys in allowed_env.items():
    service_env = services[service]["environment"]
    settings[service] = {key: service_env[key] for key in keys if key in service_env}
    if service == "chatbot":
        provider = urlsplit(service_env["LLM_BASE_URL"])
        settings[service]["llm_provider"] = provider.hostname
        settings[service]["llm_port"] = provider.port


def version(*args):
    try:
        return subprocess.check_output(args, stderr=subprocess.DEVNULL, text=True).strip().splitlines()[0]
    except (OSError, subprocess.CalledProcessError, IndexError):
        return None


tools = {
    "docker": version("docker", "version", "--format", "{{.Server.Version}}"),
    "compose": version("docker", "compose", "version", "--short"),
    "python": platform.python_version(),
    "node": version("node", "--version"),
    "lighthouse": version("lighthouse", "--version"),
    "browser": version(
        "node", "-e",
        "console.log(require('./frontend/node_modules/playwright-core/browsers.json')"
        ".browsers.find(item => item.name === 'chromium').browserVersion)",
    ),
    "postgres_image": services["postgres"]["image"],
    "redis_image": services["redis"]["image"],
}
gpu = version("nvidia-smi", "--query-gpu=name,driver_version", "--format=csv,noheader")
cpu = next((line.split(":", 1)[1].strip() for line in Path("/proc/cpuinfo").read_text().splitlines()
            if line.startswith("model name")), platform.machine())
source_paths = [
    "backend/app", "backend/Dockerfile", "backend/requirements.txt",
    "frontend/app", "frontend/components", "frontend/lib", "frontend/hooks",
    "frontend/public", "frontend/scripts", "frontend/package*.json", "frontend/*config.*",
    "frontend/Dockerfile", "frontend/proxy.ts", ":(exclude)frontend/playwright.config.ts",
    "services/gaze/app", "services/gaze/Dockerfile", "services/gaze/entrypoint.sh",
    "services/gaze/requirements*.txt", "services/chatbot/app", "services/chatbot/Dockerfile",
    "services/chatbot/entrypoint.sh", "services/chatbot/requirements*.txt",
    "db/Dockerfile", "db/migrate.sh", "db/migrations", "docker-compose.yml", "nginx",
]
meta = {
    "run_id": os.environ.get("BENCH_RUN_ID", ""),
    "created_at": datetime.now(timezone.utc).isoformat(),
    "profile": os.environ.get("BENCH_PROFILE", ""),
    "scale": os.environ.get("BENCH_SCALE", ""),
    "quick": os.environ.get("BENCH_QUICK", "0") == "1",
    "repeats": int(os.environ.get("BENCH_REPEATS", "1")),
    "reused_build": os.environ.get("BENCH_SKIP_BUILD") == "1",
    "reused_dataset": os.environ.get("BENCH_SKIP_SEED") == "1",
    "configuration": {
        "load": {key: os.environ.get(key) for key in bench_vars},
        "tools": tools,
        "hardware": {"cpu": cpu, "gpu": gpu, "logical_cpus": os.cpu_count()},
        "effective_settings": settings,
        "harness_sha256": fingerprint([
            "benchmarks/run_all.sh", "benchmarks/lib", "benchmarks/backend",
            "benchmarks/frontend", "benchmarks/gaze", "benchmarks/chatbot",
            "benchmarks/fixtures", "benchmarks/stack",
            ":(exclude)benchmarks/gaze/research-results",
        ]),
    },
    "git": {
        "commit": git("rev-parse", "HEAD"),
        "branch": git("branch", "--show-current"),
        "dirty": bool(git("status", "--porcelain", "--", *source_paths)),
        "source_sha256": fingerprint(source_paths),
    },
    "host": {
        "node": platform.node(),
        "platform": platform.platform(),
        "machine": platform.machine(),
        "cpu_count": os.cpu_count(),
    },
}
with open(target, "w", encoding="utf-8") as fh:
    json.dump(meta, fh, ensure_ascii=False, indent=2)
    fh.write("\n")
PY

echo "$OUT"
