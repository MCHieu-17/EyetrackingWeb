#!/usr/bin/env bash
# Chạy benchmark baseline trên stack cô lập.
#
#   ./benchmarks/run_all.sh --quick --scale tiny
#   ./benchmarks/run_all.sh --scale baseline
#   ./benchmarks/run_all.sh --only backend,db --quick
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck disable=SC1091
source "$ROOT_DIR/benchmarks/lib/common.sh"

PROFILE="single"
SCALE="baseline"
QUICK=0
SKIP_BUILD=0
SKIP_SEED=0
KEEP=0
REPEATS=1
ONLY=""
RUN_ID=""
K6_IMAGE="${K6_IMAGE:-grafana/k6:0.57.0}"

usage() {
  sed -n '2,6p' "$0"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --profile) PROFILE="$2"; shift 2 ;;
    --scale) SCALE="$2"; shift 2 ;;
    --quick) QUICK=1; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --skip-seed) SKIP_SEED=1; shift ;;
    --keep) KEEP=1; shift ;;
    --repeats) REPEATS="${2:?Thiếu số lượt đo}"; shift 2 ;;
    --only) ONLY="$2"; shift 2 ;;
    --run-id) RUN_ID="$2"; shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) die "Tham số không hợp lệ: $1" ;;
  esac
done

case "$SCALE" in tiny|baseline|stress) ;; *) die "Scale phải là tiny|baseline|stress" ;; esac
case "$PROFILE" in single|prod) ;; *) die "Profile phải là single|prod" ;; esac

if [ -z "$RUN_ID" ]; then
  RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-${SCALE}"
fi
[[ "$RUN_ID" =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ ]] || die "Run ID không hợp lệ"
[[ "$REPEATS" =~ ^[1-9][0-9]*$ ]] || die "Số lượt đo phải là số nguyên dương"
if [ "$REPEATS" -gt 1 ] && { [ -n "$ONLY" ] || [ "$SKIP_SEED" -eq 1 ]; }; then
  die "--repeats yêu cầu chạy đủ nhóm và seed lại mỗi lượt"
fi
RUN_ROOT="$BENCH_DIR/results/$RUN_ID"
if [ -e "$RUN_ROOT" ] && [ "$ONLY" != report ] && [ "$SKIP_SEED" -eq 0 ]; then
  die "Run đã tồn tại; chọn --run-id khác"
fi
mkdir -p "$RUN_ROOT"
if [ "$QUICK" -eq 1 ] || [ "$REPEATS" -gt 1 ]; then
  LIGHTHOUSE_RUNS=1
else
  LIGHTHOUSE_RUNS="${LIGHTHOUSE_RUNS:-3}"
fi
export BENCH_REPEATS="$REPEATS"
export BENCH_ONLY="$ONLY"
export BENCH_SKIP_BUILD="$SKIP_BUILD"
export BENCH_SKIP_SEED="$SKIP_SEED"
export K6_IMAGE LIGHTHOUSE_RUNS
export BENCH_RUN_ID="$RUN_ID"
export BENCH_PROFILE="$PROFILE"
export BENCH_SCALE="$SCALE"
export BENCH_QUICK="$QUICK"

if [ "$PROFILE" = "prod" ]; then
  export WORKER_REPLICAS="${WORKER_REPLICAS:-2}"
  export GAZE_REPLICAS="${GAZE_REPLICAS:-2}"
  export FRONTEND_REPLICAS="${FRONTEND_REPLICAS:-2}"
else
  export WORKER_REPLICAS=1
  export GAZE_REPLICAS=1
  export FRONTEND_REPLICAS=1
fi

want() {
  [ -z "$ONLY" ] && return 0
  case ",$ONLY," in *",$1,"*) return 0 ;; *) return 1 ;; esac
}

IFS=, read -ra selected <<< "$ONLY"
for stage in "${selected[@]}"; do
  case "$stage" in
    preflight|up|fixtures|seed|tokens|backend|db|frontend|gaze|chatbot|report) ;;
    *) die "Stage không hợp lệ: $stage" ;;
  esac
done

need_stack=0
need_fixtures=0
for stage in up fixtures seed tokens backend db frontend gaze chatbot; do
  if want "$stage"; then need_stack=1; fi
done
for stage in seed tokens backend db frontend gaze chatbot; do
  if want "$stage"; then need_fixtures=1; fi
done

cleanup() {
  if [ "$KEEP" -eq 0 ] && [ "$need_stack" -eq 1 ]; then
    compose down >&2
  fi
}

prepare_stack() {
  local repeat="$1"
  if [ "$need_fixtures" -eq 1 ] && [ "$SKIP_SEED" -eq 0 ]; then
    # Chỉ reset logical database/Redis thuộc chính project benchmark.
    compose down
    compose up -d --wait postgres redis
    compose exec -T postgres sh -eu -c '
      test "$POSTGRES_DB" = eyetracking_bench
      dropdb --if-exists --username="$POSTGRES_USER" "$POSTGRES_DB"
      createdb --username="$POSTGRES_USER" "$POSTGRES_DB"
    '
    compose exec -T redis redis-cli FLUSHDB SYNC >/dev/null
  fi

  local services=(backend)
  if want frontend || want backend; then services+=(nginx); fi
  if want chatbot; then services+=(chatbot); fi
  if want gaze; then services+=(gaze); fi
  local scales=()
  if want up; then
    services=()
    scales=(--scale "worker=$WORKER_REPLICAS" --scale "gaze=$GAZE_REPLICAS"
            --scale "frontend=$FRONTEND_REPLICAS")
  fi
  local build=()
  if [ "$repeat" -eq 1 ] && [ "$SKIP_BUILD" -eq 0 ]; then
    build=(--build)
    if [ "${#services[@]}" -gt 0 ] && [ "$need_fixtures" -eq 1 ]; then
      compose build chatbot
    fi
  fi
  compose up -d "${build[@]}" "${scales[@]}" "${services[@]}"
  wait_url http://127.0.0.1:8101/health 240
  if want backend || want frontend || want up; then
    wait_url http://127.0.0.1:3100/nginx-health 120
  fi
  if want chatbot; then wait_url http://127.0.0.1:8102/ready 300; fi
  if want gaze; then
    # Gaze-only chạy service qua mạng compose, không cần nginx.
    compose exec -T gaze python -c '
import time, urllib.request
for _ in range(150):
    try:
        urllib.request.urlopen("http://127.0.0.1:8000/ready", timeout=2).close()
        break
    except OSError:
        time.sleep(2)
else:
    raise SystemExit("Gaze không ready")
'
  fi
}

prepare_fixtures() {
  local fixture_dir
  fixture_dir="$(bench_path "$RUN_DIR")"
  if [ "$SKIP_SEED" -eq 0 ]; then
    # Dùng image chatbot để sinh PDF, kể cả khi chỉ đo backend.
    compose run --rm --no-deps -T --user root --entrypoint python chatbot /bench/lib/gen_fixtures.py \
      --out "$fixture_dir/lecture_20p.pdf" --meta "$fixture_dir/pdf.json" \
      --pages "${BENCH_FIXTURE_PAGES:-20}"
    if [ "$need_fixtures" -eq 1 ]; then
      local gaze_targets=()
      if [ -n "${BENCH_GAZE_TARGETS:-}" ]; then
        gaze_targets=(--gaze-targets "$BENCH_GAZE_TARGETS")
      fi
      compose exec -T --user root backend python /bench/lib/seed_bench.py "${gaze_targets[@]}" \
        --scale "$SCALE" --fixtures-dir "$fixture_dir" \
        --ingest-slides "${BENCH_INGEST_SLIDES:-20}" --out "$fixture_dir/fixtures.json"
    fi
  fi
  if [ "$need_fixtures" -eq 1 ] && { [ "$SKIP_SEED" -eq 0 ] || [ ! -r "$RUN_DIR/.runtime/tokens.json" ]; }; then
    compose exec -T --user "$(id -u):$(id -g)" backend python /bench/lib/make_tokens.py \
      --fixtures "$fixture_dir/fixtures.json" --out "$fixture_dir/.runtime/tokens.json"
  fi
}

run_k6() {
  local scenario="$1" vus="$2" duration="$3" iterations="${4:-0}"
  local label="${5:-$scenario}"
  local base_url="${6:-http://127.0.0.1:8101}"
  local slug="${label//\//_}"
  local prefix="$(bench_path "$RUN_DIR")/backend/k6/$slug"
  local args=(
    --rm --network host --user 0:0 -v "$BENCH_DIR:/bench"
    -e "BASE_URL=$base_url"
    -e "TOKEN_FILE=$(bench_path "$RUN_DIR")/.runtime/tokens.json"
    -e "FIXTURES=$(bench_path "$RUN_DIR")/fixtures.json"
    -e "SCENARIO=$scenario"
    -e "VUS=$vus"
    -e "DURATION=$duration"
    -e "ITERATIONS=$iterations"
    -e "OUT_PREFIX=$prefix"
    -e "LOGIN_EMAIL=bench-teacher@example.com"
    -e "LOGIN_PASSWORD=Password123!"
  )
  log "k6 $label vus=$vus duration=$duration iterations=$iterations"
  docker run "${args[@]}" "$K6_IMAGE" run --quiet --no-color /bench/backend/k6/api.js
}

run_backend() {
  if ! docker image inspect "$K6_IMAGE" >/dev/null 2>&1; then
    warn "Chưa có image $K6_IMAGE; thử pull..."
    docker pull "$K6_IMAGE" >/dev/null || die "Không pull được $K6_IMAGE"
  fi

  local duration="30s"
  local read_vus=20 heavy_vus=5
  if [ "$QUICK" -eq 1 ]; then
    duration="10s"; read_vus=5; heavy_vus=2
  fi

  if [ "$QUICK" -eq 1 ]; then
    local scenarios="enrollments outline lesson_contents session_contents teacher_courses course_students course_visits aoi_summary replay samples"
  else
    local scenarios="enrollments outline lesson_contents session_contents teacher_courses teacher_tree course_students course_visits visit_summary replay samples aoi_summary heatmap export_visit export_lesson publish quiz login health"
  fi

  # Xoá summary cũ để lần chạy lại không trộn số liệu.
  rm -f "$RUN_DIR"/backend/k6/*.summary.json "$RUN_DIR"/backend/k6/*.summary.md
  "$ROOT_DIR/benchmarks/backend/collect_pg.sh" "$RUN_DIR" before >/dev/null || true
  "$ROOT_DIR/benchmarks/backend/redis_snapshot.sh" "$RUN_DIR" before >/dev/null || true

  for scenario in $scenarios; do
    case "$scenario" in
      login|publish) ;;
      *) run_k6 "$scenario" 1 5s 3 "test-warmup-$scenario" ;;
    esac
    case "$scenario" in
      login|publish)
        run_k6 "$scenario" 1 "$duration" 1 ;;
      aoi_summary|replay|export_visit|export_lesson|teacher_courses)
        run_k6 "$scenario" "$heavy_vus" "$duration" 0 ;;
      *)
        run_k6 "$scenario" "$read_vus" "$duration" 0 ;;
    esac
  done

  # Auth memory-hit: 1 VU để đo p95 end-to-end; probe riêng đo dependency auth.
  run_k6 me 1 "10s" 0 "auth-me"
  compose exec -T --user root backend python /bench/backend/auth_probe.py \
    --fixtures "$(bench_path "$RUN_DIR/fixtures.json")" \
    --iterations 500 \
    --out "$(bench_path "$RUN_DIR/backend/auth_probe.json")"
  # Add 200 học viên: request đầu là cold batch (INSERT + một pipeline UNLINK).
  run_k6 add_students 1 "10s" 1 "add-students-cold"
  run_k6 add_students 1 "10s" 10 "add-students-repeat"

  # Worker polling phải nằm ngoài cửa sổ đếm query/request.
  local workers=()
  for worker in worker content-worker embedding-worker; do
    if [ -n "$(compose ps --status running -q "$worker")" ]; then workers+=("$worker"); fi
  done
  if [ "${#workers[@]}" -gt 0 ]; then compose stop "${workers[@]}"; fi
  # Query-count probe: 1 VU, 20 iteration, reset stats từng scenario.
  for scenario in enrollments outline teacher_courses course_students course_visits aoi_summary replay samples session_contents; do
    "$ROOT_DIR/benchmarks/backend/collect_pg.sh" "$RUN_DIR" reset >/dev/null
    run_k6 "$scenario" 1 "1s" 20 "qcount-$scenario"
    "$ROOT_DIR/benchmarks/backend/collect_pg.sh" "$RUN_DIR" "query-$scenario" >/dev/null || true
  done

  # Gaze batch write load.
  local gaze_vus=25
  [ "$QUICK" -eq 1 ] && gaze_vus=8
  local targets nginx_vus=30 nginx_offset=0
  targets="$(json_get "$RUN_DIR/fixtures.json" 'len(d["gaze_targets"])')"
  (( gaze_vus <= targets )) || gaze_vus="$targets"
  (( nginx_vus <= targets )) || nginx_vus="$targets"
  if (( targets >= gaze_vus + nginx_vus )); then nginx_offset="$gaze_vus"; fi
  log "k6 gaze batch vus=$gaze_vus samples=40"
  docker run --rm --network host --user 0:0 -v "$BENCH_DIR:/bench" \
    -e "BASE_URL=http://127.0.0.1:8101" \
    -e "TOKEN_FILE=$(bench_path "$RUN_DIR")/.runtime/tokens.json" \
    -e "FIXTURES=$(bench_path "$RUN_DIR")/fixtures.json" \
    -e "VUS=$gaze_vus" -e "DURATION=$duration" -e "SAMPLES=40" \
    -e "OUT_PREFIX=$(bench_path "$RUN_DIR")/backend/k6/gaze_batch" \
    "$K6_IMAGE" run --quiet --no-color /bench/backend/k6/gaze_batch.js

  # Gate Phase 9: 30 HS sau NAT, 1 batch/1,5 s, qua nginx :3100.
  log "k6 gaze batch qua nginx vus=$nginx_vus batch/1.5s"
  docker run --rm --network host --user 0:0 -v "$BENCH_DIR:/bench" \
    -e "BASE_URL=http://127.0.0.1:3100" \
    -e "TOKEN_FILE=$(bench_path "$RUN_DIR")/.runtime/tokens.json" \
    -e "FIXTURES=$(bench_path "$RUN_DIR")/fixtures.json" \
    -e "VUS=$nginx_vus" -e "DURATION=$duration" -e "SAMPLES=40" \
    -e "BATCH_PER_SECOND=0.666" -e "AFFINITY=1" -e "TARGET_OFFSET=$nginx_offset" \
    -e "OUT_PREFIX=$(bench_path "$RUN_DIR")/backend/k6/gaze_batch_nginx" \
    "$K6_IMAGE" run --quiet --no-color /bench/backend/k6/gaze_batch.js

  "$ROOT_DIR/benchmarks/backend/redis_snapshot.sh" "$RUN_DIR" after >/dev/null || true
  "$ROOT_DIR/benchmarks/backend/collect_pg.sh" "$RUN_DIR" after >/dev/null || true
  "$ROOT_DIR/benchmarks/backend/run_explain.sh" "$RUN_DIR" "$RUN_DIR/fixtures.json" >/dev/null
  if [ "$QUICK" -eq 0 ]; then
    compose exec -T --user root backend python /bench/backend/analysis_probe.py \
      --out "$(bench_path "$RUN_DIR/backend/analysis_probe.json")"
    compose exec -T --user root backend python /bench/backend/export_probe.py \
      --out "$(bench_path "$RUN_DIR/backend/export_probe.json")"
  fi
}

if [ "$need_stack" -eq 1 ]; then
  [[ "$PROJECT" == eyelearning-bench || "$PROJECT" == eyelearning-bench-* ]] \
    || die "Tên project benchmark không hợp lệ: $PROJECT"
  [ "${BENCH_DB:-eyetracking_bench}" = eyetracking_bench ] || die "DB benchmark phải là eyetracking_bench"
  exec 9>"$BENCH_DIR/results/.stack.lock"
  flock -n 9 || die "Stack benchmark đang được một lần chạy khác sử dụng"
fi
if want preflight; then "$BENCH_DIR/preflight.sh"; fi
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ "$ONLY" != report ]; then
  for ((repeat=1; repeat<=REPEATS; repeat++)); do
    RUN_DIR="$RUN_ROOT"
    if [ "$REPEATS" -gt 1 ]; then RUN_DIR="$RUN_ROOT/repeat-$repeat"; fi
    mkdir -p "$RUN_DIR/backend/k6"
    log "run_id=$RUN_ID profile=$PROFILE scale=$SCALE quick=$QUICK repeat=$repeat/$REPEATS"
    if [ "$need_stack" -eq 1 ]; then prepare_stack "$repeat"; fi
    "$BENCH_DIR/lib/env_snapshot.sh" "$RUN_DIR" >/dev/null
    if [ "$need_fixtures" -eq 1 ] || want fixtures; then prepare_fixtures; fi

    if want backend; then
      run_backend
    elif want db; then
      "$BENCH_DIR/backend/collect_pg.sh" "$RUN_DIR" before >/dev/null
      "$BENCH_DIR/backend/run_explain.sh" "$RUN_DIR" "$RUN_DIR/fixtures.json" >/dev/null
      "$BENCH_DIR/backend/collect_pg.sh" "$RUN_DIR" after >/dev/null
    fi

    mode=full
    if [ "$QUICK" -eq 1 ]; then mode=quick; fi
    if want frontend; then
      "$BENCH_DIR/frontend/run.sh" \
        "$RUN_DIR" "$RUN_DIR/fixtures.json" "$RUN_DIR/.runtime/tokens.json"
    fi
    if want gaze; then
      "$BENCH_DIR/gaze/run.sh" "$RUN_DIR" "$mode"
    fi
    if want chatbot; then
      "$BENCH_DIR/chatbot/run.sh" \
        "$RUN_DIR" "$RUN_DIR/fixtures.json" "$RUN_DIR/.runtime/tokens.json" "$mode"
    fi
    if want backend && [ "$QUICK" -eq 0 ]; then
      compose exec -T --user root backend python /bench/backend/maintenance_probe.py \
        --out "$(bench_path "$RUN_DIR/backend/maintenance_probe.json")"
    fi
    touch "$RUN_DIR/.complete"
  done
fi

report_args=()
if [ -z "$ONLY" ] && [ "$QUICK" -eq 0 ]; then report_args+=(--require-full); fi
if [ "$ONLY" = report ]; then
  metadata="$RUN_ROOT/meta.json"
  if [ -f "$RUN_ROOT/repeat-1/meta.json" ]; then metadata="$RUN_ROOT/repeat-1/meta.json"; fi
  require_file "$metadata"
  full="$(json_get "$metadata" 'not d["quick"] and not d["configuration"]["load"]["BENCH_ONLY"]')"
  if [ "$full" = True ]; then report_args+=(--require-full); fi
fi
if [ -f "$RUN_ROOT/meta.json" ] || compgen -G "$RUN_ROOT/repeat-*/meta.json" >/dev/null; then
  python3 "$BENCH_DIR/report/summarize.py" --run-dir "$RUN_ROOT" "${report_args[@]}"
fi
log "xong: $RUN_ROOT"
