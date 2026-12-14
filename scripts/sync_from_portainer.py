#!/usr/bin/env python3
"""scripts/sync_from_portainer.py — kéo PostgreSQL từ stack Portainer về local.

Mục đích
--------
Lấy toàn bộ dữ liệu Postgres của stack production (deploy qua Portainer) về
database local đang chạy trong Docker Compose, để debug trên dữ liệu thật.
Media/PDF không cần copy: local và production dùng chung bucket R2
(STORAGE_PROVIDER=r2), nên chỉ Postgres là cần đồng bộ.

Bảo đảm phía Portainer chỉ ĐỌC
------------------------------
* Chỉ gửi GET tới Portainer API và exec đúng hai lệnh: `pg_dump` và `psql SELECT`.
* `pg_dump` chạy với `PGOPTIONS=-c default_transaction_read_only=on` nên
  PostgreSQL sẽ từ chối mọi câu lệnh ghi, kể cả khi có lỗi logic.
* Dump được stream qua stdout của exec về máy này; KHÔNG tạo file, không
  stop/start container, không sửa volume nào trên production.

Cách dùng
---------
1) Điền vào .env (file đã gitignore):

       PORTAINER_URL=https://portainer.example.com:9443
       PORTAINER_API_KEY=ptr_xxxxxxxxxxxxxxxx

   Tuỳ chọn:
       PORTAINER_ENDPOINT_ID=1   # khi tài khoản thấy nhiều environment
       PORTAINER_STACK=eyelearning-prod
       PORTAINER_INSECURE=1      # chứng chỉ self-signed

2) Chạy:

       ./scripts/sync_from_portainer.py            # chỉ kiểm tra, không đổi gì
       ./scripts/sync_from_portainer.py --apply    # đồng bộ thật
       ./scripts/sync_from_portainer.py --apply -y # không hỏi xác nhận

Trước khi ghi đè, script luôn tự backup database local vào backups/.

Yêu cầu local: Python 3.9+, Docker + docker compose, stack local đang chạy
service `postgres`. Không cần jq/psql trên host.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENV_PATH = ROOT / ".env"
MIGRATIONS_DIR = ROOT / "db" / "migrations"
BACKUP_DIR = ROOT / "backups"
WRITERS = ("backend", "worker", "embedding-worker", "content-worker", "chatbot")
SCHEMA_GENERATION = "13"
CHUNK = 1 << 16


class SyncError(RuntimeError):
    """Lỗi có thông điệp thân thiện, không in traceback."""


# ---------------------------------------------------------------------------
# .env
# ---------------------------------------------------------------------------


def read_dotenv(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :].lstrip()
        key, sep, val = line.partition("=")
        if not sep:
            continue
        key, val = key.strip(), val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
            val = val[1:-1]
        values[key] = val
    return values


DOTENV = read_dotenv(ENV_PATH)
ENV: dict[str, str] = {**DOTENV, **os.environ}

PG_USER = ENV.get("POSTGRES_USER", "").strip()
PG_DB = ENV.get("POSTGRES_DB", "").strip()


def log(message: str) -> None:
    print(f"[sync] {message}", flush=True)


def die(message: str) -> "SyncError":
    return SyncError(message)


# ---------------------------------------------------------------------------
# Docker exec stream (multiplexed 8-byte frame của Docker API)
# ---------------------------------------------------------------------------


class _Demuxer:
    """Tách stream Docker (stdout/stderr) hoặc chấp nhận raw stream."""

    def __init__(self) -> None:
        self.mode: str | None = None
        self.buf = b""

    def feed(self, data: bytes):
        self.buf += data
        while True:
            if self.mode is None:
                if len(self.buf) < 8:
                    return
                if self.buf[0] in (0, 1, 2) and self.buf[1:4] == b"\0\0\0":
                    self.mode = "mux"
                else:
                    self.mode = "raw"
                    payload, self.buf = self.buf, b""
                    yield 1, payload
                    return
            if self.mode == "raw":
                payload, self.buf = self.buf, b""
                if payload:
                    yield 1, payload
                return
            if len(self.buf) < 8:
                return
            stream = self.buf[0]
            size = int.from_bytes(self.buf[4:8], "big")
            if len(self.buf) < 8 + size:
                return
            payload = self.buf[8 : 8 + size]
            self.buf = self.buf[8 + size :]
            yield stream, payload

    def flush(self):
        if self.buf:
            payload, self.buf = self.buf, b""
            yield 1, payload


# ---------------------------------------------------------------------------
# Portainer API
# ---------------------------------------------------------------------------


class Portainer:
    def __init__(
        self,
        url: str,
        api_key: str,
        insecure: bool,
        endpoint_id: str | None,
        stack: str | None,
    ) -> None:
        url = url.strip().rstrip("/")
        if not url.startswith(("http://", "https://")):
            raise die(f"PORTAINER_URL phải có scheme http/https: {url!r}")
        if url.endswith("/api"):
            url = url[: -len("/api")]
        self.base = f"{url}/api"
        self.key = api_key
        self.stack = (stack or "").strip()
        self.ctx = None
        if insecure:
            self.ctx = ssl._create_unverified_context()
        self.endpoint_id = (endpoint_id or "").strip()
        self.ep: int | str = 0
        self.pg_id = ""
        self.compose_project = ""
        self.migrate_image = "?"
        self._resolve()

    # -- HTTP ---------------------------------------------------------
    def _request(
        self,
        method: str,
        path: str,
        payload: dict | None = None,
        timeout: float = 120,
    ):
        data = None
        headers = {"X-API-Key": self.key, "Accept": "application/json"}
        if payload is not None:
            data = json.dumps(payload).encode()
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(
            f"{self.base}{path}", data=data, headers=headers, method=method
        )
        try:
            return urllib.request.urlopen(
                request, timeout=timeout, context=self.ctx
            )
        except urllib.error.HTTPError as exc:
            body = exc.read(400).decode("utf-8", "replace").strip()
            raise die(
                f"Portainer API {method} {path} → HTTP {exc.code}"
                + (f": {body}" if body else "")
            ) from exc
        except urllib.error.URLError as exc:
            raise die(f"không kết nối được {self.base}: {exc.reason}") from exc

    def json(
        self, method: str, path: str, payload: dict | None = None, timeout: float = 120
    ):
        with self._request(method, path, payload, timeout) as resp:
            body = resp.read()
        return json.loads(body) if body else None

    @property
    def docker(self) -> str:
        return f"/endpoints/{self.ep}/docker"

    # -- discovery ----------------------------------------------------
    def _resolve(self) -> None:
        endpoints = self.json("GET", "/endpoints")
        if not endpoints:
            raise die("tài khoản Portainer không thấy environment nào")
        if self.endpoint_id:
            ids = {str(e["Id"]) for e in endpoints}
            if self.endpoint_id not in ids:
                raise die(
                    f"PORTAINER_ENDPOINT_ID={self.endpoint_id} không tồn tại; "
                    f"có: {', '.join(sorted(ids))}"
                )
            self.ep = int(self.endpoint_id)
        elif len(endpoints) == 1:
            self.ep = int(endpoints[0]["Id"])
        else:
            listing = "\n".join(
                f"  endpoint {e['Id']}: {e.get('Name', '')}" for e in endpoints
            )
            raise die(
                "tài khoản thấy nhiều environment — đặt PORTAINER_ENDPOINT_ID:\n"
                + listing
            )

        containers = self.json("GET", f"{self.docker}/containers/json?all=1")
        candidates = [
            c
            for c in containers
            if c.get("Labels", {}).get("com.docker.compose.service") == "postgres"
        ]
        if self.stack:
            candidates = [
                c
                for c in candidates
                if c.get("Labels", {}).get("com.docker.compose.project") == self.stack
            ]
        if len(candidates) != 1:
            found = "\n".join(
                f"  stack={c['Labels'].get('com.docker.compose.project')} "
                f"{c.get('Names', [''])[0]}"
                for c in candidates
            ) or "  (không có container postgres)"
            raise die(
                "không xác định được duy nhất container postgres — "
                "đặt PORTAINER_STACK=<tên stack>:\n" + found
            )
        pg = candidates[0]
        self.pg_id = pg["Id"]
        self.compose_project = pg["Labels"].get("com.docker.compose.project", "?")
        for c in containers:
            labels = c.get("Labels", {})
            if (
                labels.get("com.docker.compose.service") == "migrate"
                and labels.get("com.docker.compose.project") == self.compose_project
            ):
                self.migrate_image = c.get("Image", "?")
                break

    # -- exec ---------------------------------------------------------
    def _exec_create(self, cmd: list[str]) -> str:
        data = self.json(
            "POST",
            f"{self.docker}/containers/{self.pg_id}/exec",
            {"AttachStdout": True, "AttachStderr": True, "Tty": False, "Cmd": cmd},
        )
        eid = (data or {}).get("Id")
        if not eid:
            raise die("Portainer không trả về exec Id")
        return eid

    def _exec_exit_code(self, eid: str, polls: int = 600) -> int:
        for _ in range(polls):
            info = self.json("GET", f"{self.docker}/exec/{eid}/json") or {}
            if not info.get("Running"):
                code = info.get("ExitCode")
                return int(code) if code is not None else -1
            time.sleep(0.2)
        raise die("exec trên prod không kết thúc (timeout)")

    def exec_run(
        self,
        cmd: list[str],
        timeout: float = 120,
        sink=None,
    ) -> tuple[int, bytes, bytes]:
        """Chạy lệnh trong container postgres, trả (exit_code, stdout, stderr).

        sink: callback nhận từng chunk stdout (dùng cho dump lớn) thay vì giữ
        toàn bộ trong RAM.
        """
        eid = self._exec_create(cmd)
        demux = _Demuxer()
        out_parts: list[bytes] = []
        err_parts: list[bytes] = []

        def consume(frames) -> None:
            for stream, payload in frames:
                if stream == 2:
                    err_parts.append(payload)
                elif sink is not None:
                    sink(payload)
                else:
                    out_parts.append(payload)

        start = f"{self.docker}/exec/{eid}/start"
        try:
            with self._request(
                "POST", start, {"Detach": False, "Tty": False}, timeout=timeout
            ) as resp:
                while True:
                    chunk = resp.read(CHUNK)
                    if not chunk:
                        break
                    consume(demux.feed(chunk))
                consume(demux.flush())
        except (TimeoutError, OSError) as exc:
            raise die(f"stream exec bị ngắt giữa chừng: {exc}") from exc
        return (
            self._exec_exit_code(eid),
            b"".join(out_parts),
            b"".join(err_parts),
        )

    def psql(self, query: str, timeout: float = 120) -> str:
        """SELECT trên prod. Dùng sh để lấy POSTGRES_USER/DB từ env container."""
        script = (
            'exec psql -v ON_ERROR_STOP=1 -tA -q -F "|" '
            '-U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"'
        )
        code, out, err = self.exec_run(
            ["sh", "-c", script, "sh", query], timeout=timeout
        )
        if code != 0:
            detail = err.decode("utf-8", "replace").strip()
            raise die(f"psql trên prod lỗi (exit {code}): {detail}")
        return out.decode("utf-8", "replace").strip()

    def dump(self, target: Path) -> int:
        """pg_dump -Fc, stream thẳng về file local; prod không ghi file nào."""
        script = (
            'export PGOPTIONS="-c default_transaction_read_only=on"; '
            'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom'
        )
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(target.name + ".partial")
        written = 0
        try:
            with partial.open("wb") as fh:

                def sink(payload: bytes) -> None:
                    nonlocal written
                    fh.write(payload)
                    written += len(payload)

                code, _, err = self.exec_run(
                    ["sh", "-c", script], timeout=3600, sink=sink
                )
        except BaseException:
            partial.unlink(missing_ok=True)
            raise
        if code != 0:
            partial.unlink(missing_ok=True)
            detail = err.decode("utf-8", "replace").strip()
            raise die(f"pg_dump trên prod lỗi (exit {code}): {detail}")
        with partial.open("rb") as fh:
            magic = fh.read(5)
        if magic != b"PGDMP":
            partial.unlink(missing_ok=True)
            raise die(
                "dữ liệu nhận được không phải pg_dump custom format "
                f"(magic={magic!r}); Portainer proxy có thể đã can thiệp stream"
            )
        partial.replace(target)
        return written


# ---------------------------------------------------------------------------
# Thu thập thông tin
# ---------------------------------------------------------------------------


def collect_prod(client: Portainer) -> dict:
    generation = client.psql(
        "select value from app_metadata where key = 'schema_generation'"
    )
    migrations = []
    for line in client.psql(
        "select filename || '|' || checksum from schema_migrations order by filename"
    ).splitlines():
        filename, _, checksum = line.partition("|")
        if filename:
            migrations.append((filename, checksum))
    counts = parse_counts(
        client.psql(
            "select (select count(*) from users), (select count(*) from courses), "
            "(select count(*) from lessons), (select count(*) from slides), "
            "(select count(*) from content_views), (select count(*) from gaze_samples)"
        )
    )
    size = client.psql(
        "select pg_size_pretty(pg_database_size(current_database()))"
    )
    tables = [
        line
        for line in client.psql(
            "select relname || '  ' || pg_size_pretty(pg_total_relation_size(c.oid)) "
            "from pg_class c join pg_namespace n on n.oid = c.relnamespace "
            "where n.nspname = 'public' and c.relkind = 'r' "
            "order by pg_total_relation_size(c.oid) desc limit 5"
        ).splitlines()
        if line.strip()
    ]
    return {
        "generation": generation,
        "migrations": migrations,
        "counts": counts,
        "size": size,
        "tables": tables,
    }


COUNT_KEYS = ("users", "courses", "lessons", "slides", "presentations", "gaze_samples")


def parse_counts(raw: str) -> dict[str, int]:
    values = [v.strip() for v in raw.split("|")]
    if len(values) != len(COUNT_KEYS):
        raise die(f"không đọc được số dòng từ prod: {raw!r}")
    return dict(zip(COUNT_KEYS, (int(v) for v in values)))


def compose(*args: str, check: bool = True, capture: bool = False):
    cmd = ["docker", "compose", *args]
    if capture:
        return subprocess.run(
            cmd, cwd=ROOT, env=ENV, capture_output=True, text=True, check=False
        )
    return subprocess.run(cmd, cwd=ROOT, env=ENV, check=check)


def local_ready() -> bool:
    proc = compose("ps", "--status", "running", "--services", capture=True)
    if proc.returncode != 0:
        return False
    return "postgres" in proc.stdout.split()


def local_psql(query: str) -> str:
    proc = subprocess.run(
        [
            "docker", "compose", "exec", "-T", "postgres", "psql",
            "-U", PG_USER, "-d", PG_DB,
            "-v", "ON_ERROR_STOP=1", "-tA", "-q", "-F", "|", "-c", query,
        ],
        cwd=ROOT, env=ENV, capture_output=True, text=True,
    )
    if proc.returncode != 0:
        raise die(
            "không truy vấn được postgres local: "
            + (proc.stderr.strip() or proc.stdout.strip())
        )
    return proc.stdout.strip()


def collect_local() -> dict:
    generation = local_psql(
        "select value from app_metadata where key = 'schema_generation'"
    )
    counts = parse_counts(
        local_psql(
            "select (select count(*) from users), (select count(*) from courses), "
            "(select count(*) from lessons), (select count(*) from slides), "
            "(select count(*) from content_views), (select count(*) from gaze_samples)"
        )
    )
    return {"generation": generation, "counts": counts}


# ---------------------------------------------------------------------------
# Kiểm tra tương thích
# ---------------------------------------------------------------------------


def file_checksums() -> dict[str, str]:
    checksums: dict[str, str] = {}
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        checksums[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
    return checksums


def check_compatibility(prod: dict) -> tuple[list[str], list[str]]:
    problems: list[str] = []
    if prod["generation"] != SCHEMA_GENERATION:
        problems.append(
            f"prod schema_generation={prod['generation']!r}, cần {SCHEMA_GENERATION}"
        )
    if not prod["migrations"]:
        problems.append("prod không có bản ghi schema_migrations nào")
    local_files = file_checksums()
    prod_names = {name for name, _ in prod["migrations"]}
    for name, checksum in prod["migrations"]:
        if name not in local_files:
            problems.append(
                f"prod có migration {name} mà repo local không có "
                "(code local cũ hơn production)"
            )
        elif local_files[name] != checksum:
            problems.append(
                f"checksum lệch cho {name}: prod={checksum[:12]}… "
                f"local={local_files[name][:12]}…"
            )
    pending = sorted(set(local_files) - prod_names)
    return problems, pending


# ---------------------------------------------------------------------------
# Local DB: backup và restore
# ---------------------------------------------------------------------------


def backup_local() -> Path:
    BACKUP_DIR.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target = BACKUP_DIR / f"local-pre-sync-{stamp}.dump"
    with target.open("wb") as fh:
        proc = subprocess.run(
            [
                "docker", "compose", "exec", "-T", "postgres", "pg_dump",
                "-U", PG_USER, "-d", PG_DB, "--format=custom",
            ],
            cwd=ROOT, env=ENV, stdout=fh, stderr=subprocess.PIPE,
        )
    if proc.returncode != 0:
        target.unlink(missing_ok=True)
        raise die(
            "pg_dump local thất bại: "
            + proc.stderr.decode("utf-8", "replace").strip()
        )
    with target.open("rb") as fh:
        if fh.read(5) != b"PGDMP":
            target.unlink(missing_ok=True)
            raise die(f"backup local không hợp lệ: {target}")
    return target


def restore_local(dump: Path) -> None:
    """pg_restore --clean --if-exists → sed search_path → psql (như backup.sh)."""
    with dump.open("rb") as dump_fh, tempfile.TemporaryFile() as restore_err, \
            tempfile.TemporaryFile() as psql_out, tempfile.TemporaryFile() as psql_err:
        restore = subprocess.Popen(
            [
                "docker", "compose", "exec", "-T", "postgres", "pg_restore",
                "--clean", "--if-exists", "--file=-",
            ],
            cwd=ROOT, env=ENV, stdin=dump_fh,
            stdout=subprocess.PIPE, stderr=restore_err,
        )
        sed = subprocess.Popen(
            [
                "sed",
                "s/set_config('search_path', '', false)/"
                "set_config('search_path', 'public', false)/",
            ],
            stdin=restore.stdout, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        assert restore.stdout is not None and sed.stdout is not None
        psql = subprocess.Popen(
            [
                "docker", "compose", "exec", "-T", "postgres", "psql",
                "-U", PG_USER, "-d", PG_DB, "-v", "ON_ERROR_STOP=1",
            ],
            cwd=ROOT, env=ENV, stdin=sed.stdout,
            stdout=psql_out, stderr=psql_err,
        )
        # Đóng đầu đọc ở parent để SIGPIPE lan đúng chuỗi pipe.
        restore.stdout.close()
        sed.stdout.close()
        restore_code = restore.wait()
        sed_code = sed.wait()
        psql_code = psql.wait()
        restore_err.seek(0)
        psql_err.seek(0)
        restore_message = restore_err.read().decode("utf-8", "replace").strip()
        psql_message = psql_err.read().decode("utf-8", "replace").strip()

    if restore_code != 0:
        raise die(
            f"pg_restore lỗi (exit {restore_code}):\n{restore_message[-2000:]}"
        )
    if sed_code != 0:
        raise die(f"sed lỗi (exit {sed_code}) khi xử lý dump")
    if psql_code != 0:
        raise die(
            f"psql nạp dump lỗi (exit {psql_code}):\n{psql_message[-4000:]}"
        )


# ---------------------------------------------------------------------------
# In báo cáo
# ---------------------------------------------------------------------------


def print_report(client: Portainer, prod: dict, local: dict | None) -> None:
    print()
    print(f"== PORTAINER (endpoint {client.ep}, stack {client.compose_project}) ==")
    print(f"postgres container : {client.pg_id[:12]}")
    print(f"migrations image   : {client.migrate_image}")
    print(f"schema_generation  : {prod['generation']}")
    print(f"dung lượng DB      : {prod['size']}")
    print(f"số dòng            : {format_counts(prod['counts'])}")
    if prod["tables"]:
        print("bảng lớn nhất      :")
        for row in prod["tables"]:
            print(f"  {row}")
    print(f"migrations         : {', '.join(n for n, _ in prod['migrations'])}")
    print()
    print("== LOCAL ==")
    if local is None:
        print("(stack local chưa chạy — bỏ qua kiểm tra DB local)")
    else:
        print(f"schema_generation  : {local['generation']}")
        print(f"số dòng            : {format_counts(local['counts'])}")
    print()


def format_counts(counts: dict[str, int]) -> str:
    return " ".join(f"{key}={value}" for key, value in counts.items())


def human_size(num: int) -> str:
    value = float(num)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{num} B"


# ---------------------------------------------------------------------------
# Luồng chính
# ---------------------------------------------------------------------------


def run_pull(client: Portainer, prod: dict, pending: list[str], assume_yes: bool) -> None:
    local = collect_local()
    if not assume_yes:
        if not sys.stdin.isatty():
            raise die("cần --yes khi chạy không tương tác")
        current = format_counts(local["counts"])
        print(f"Database local '{PG_DB}' hiện có: {current}")
        print("Toàn bộ database local sẽ bị THAY bằng dump từ production.")
        answer = input("Tiếp tục? [y/N] ").strip().lower()
        if answer not in ("y", "yes"):
            raise die("đã huỷ theo yêu cầu")

    log("1/7 backup database local")
    local_backup = backup_local()
    log(f"    → {local_backup.relative_to(ROOT)}")

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    BACKUP_DIR.mkdir(exist_ok=True)
    dump_path = BACKUP_DIR / f"prod-pull-{stamp}.dump"
    log("2/7 pg_dump prod (read-only, stream về máy này)")
    size = client.dump(dump_path)
    log(f"    → {dump_path.relative_to(ROOT)} ({human_size(size)})")

    stopped = False
    try:
        log("3/7 stop writer local: " + ", ".join(WRITERS))
        compose("stop", *WRITERS)
        stopped = True

        log("4/7 restore vào postgres local")
        restore_local(dump_path)

        log("5/7 áp migration local còn thiếu")
        if pending:
            log(f"    → {', '.join(pending)}")
        compose("run", "--rm", "migrate")
    except BaseException:
        if stopped:
            log("6/7 start lại writer local sau lỗi")
            compose("up", "-d", *WRITERS, check=False)
        print()
        print(
            "[sync] Đã dừng giữa chừng. Database local có thể đang dở dang.\n"
            f"[sync] Khôi phục bản backup vừa tạo:\n"
            f"       ./scripts/backup.sh --restore {local_backup.relative_to(ROOT)} --yes"
        )
        raise
    else:
        log("6/7 start lại writer local")
        compose("up", "-d", *WRITERS)

    log("7/7 verify")
    final = collect_local()
    print()
    print(f"schema_generation : {final['generation']}")
    print(f"prod (lúc dump)   : {format_counts(prod['counts'])}")
    print(f"local sau restore : {format_counts(final['counts'])}")
    for key, value in prod["counts"].items():
        if final["counts"].get(key) != value:
            print(
                f"[sync] LƯU Ý: {key} lệch (prod={value}, "
                f"local={final['counts'].get(key)}) — prod có thể đã đổi "
                "sau thời điểm dump."
            )
    health = compose("ps", "--status", "running", "--services", capture=True)
    if "nginx" in health.stdout.split():
        # backend vừa start lại nên chờ tối đa 30s trước khi báo lỗi.
        error: Exception | None = None
        for _ in range(15):
            try:
                with urllib.request.urlopen(
                    "http://localhost:3000/api/health", timeout=5
                ) as resp:
                    print(f"/api/health       : {resp.read().decode()}")
                    error = None
                    break
            except OSError as exc:
                error = exc
                time.sleep(2)
        if error is not None:
            print(f"/api/health       : không gọi được ({error})")
    print()
    log("hoàn tất. Production không bị thay đổi (chỉ đọc).")


def build_client() -> Portainer:
    if not PG_USER or not PG_DB:
        raise die(
            "thiếu POSTGRES_USER/POSTGRES_DB trong .env — "
            "dùng file .env của repo này"
        )
    url = ENV.get("PORTAINER_URL", "").strip()
    key = (ENV.get("PORTAINER_API_KEY") or ENV.get("PORTAINER_TOKEN") or "").strip()
    if not url or not key or key.lower() in ("ptr_xxx", "changeme", "your-token"):
        raise die(
            "thiếu cấu hình Portainer trong .env. Thêm:\n"
            "    PORTAINER_URL=https://<portainer-host>:9443\n"
            "    PORTAINER_API_KEY=<token tạo ở My account → Access tokens>"
        )
    return Portainer(
        url=url,
        api_key=key,
        insecure=ENV.get("PORTAINER_INSECURE", "") == "1",
        endpoint_id=ENV.get("PORTAINER_ENDPOINT_ID", ""),
        stack=ENV.get("PORTAINER_STACK", ""),
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Kéo PostgreSQL từ stack Portainer về database local. "
            "Phía production chỉ đọc (pg_dump stream, không ghi file)."
        )
    )
    parser.add_argument(
        "--apply", action="store_true", help="thực sự ghi đè database local"
    )
    parser.add_argument(
        "--yes", "-y", action="store_true", help="không hỏi xác nhận"
    )
    args = parser.parse_args(argv)

    try:
        client = build_client()
        prod = collect_prod(client)

        problems, pending = check_compatibility(prod)
        local = collect_local() if local_ready() else None
        print_report(client, prod, local)

        if problems:
            sys.stdout.flush()
            print("[sync] KHÔNG thể đồng bộ:", file=sys.stderr)
            for problem in problems:
                print(f"  - {problem}", file=sys.stderr)
            hint = (
                "Cập nhật code/image production về cùng bộ migration với repo "
                "này (hoặc pull code mới hơn) rồi chạy lại."
            )
            print(f"[sync] {hint}", file=sys.stderr)
            return 2

        if pending:
            log(f"sau restore sẽ áp thêm migration local: {', '.join(pending)}")

        if not args.apply:
            print()
            print("[sync] Kế hoạch khi chạy --apply:")
            print("  1) backup database local vào backups/")
            print("  2) pg_dump prod (read-only) → backups/prod-pull-<ts>.dump")
            print(f"  3) stop {', '.join(WRITERS)} (local)")
            print("  4) pg_restore --clean --if-exists vào postgres local")
            print("  5) docker compose run --rm migrate")
            print("  6) start lại các service đã stop")
            print("  7) verify schema_generation + số dòng")
            print()
            log("dry-run — thêm --apply để thực thi")
            return 0

        if local is None:
            raise die(
                "stack local chưa chạy (không thấy service postgres). "
                "Chạy `docker compose up -d` rồi thử lại."
            )
        run_pull(client, prod, pending, args.yes)
        return 0
    except SyncError as exc:
        print(f"[sync] LỖI: {exc}", file=sys.stderr)
        return 1
    except subprocess.CalledProcessError as exc:
        command = " ".join(str(part) for part in exc.cmd)
        print(f"[sync] LỖI: lệnh thất bại (exit {exc.returncode}): {command}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\n[sync] đã huỷ (Ctrl-C)", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
