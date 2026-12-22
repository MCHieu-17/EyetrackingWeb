# Backend — Eyetracking

FastAPI backend cho nền tảng học trực tuyến có gaze tracking. API, worker phân
tích, content-worker và embedding-worker dùng chung package `app`.

## Cấu trúc

```text
backend/app/
├── main.py              # FastAPI app, middleware, router, schema guard
├── worker.py            # entrypoint worker analyze_lesson
├── content_worker.py    # entrypoint worker import_slides
├── embedding_worker.py  # entrypoint worker index_slides
├── worker_loop.py       # vòng poll/log dùng chung
├── maintenance.py       # retention + dọn session hết hạn
├── api/
│   ├── deps.py          # auth, RBAC, rate-limit dependency
│   ├── access.py        # HTTP wrapper cho access policy
│   └── routes/          # transport/validation, prefix theo actor
├── core/                # config, security, CSRF, rate limit, logging
├── crud/                # truy vấn user/profile dùng chung
├── db/                  # SQLAlchemy session/Base/Redis
├── models/              # ánh xạ 24 bảng schema generation 13
├── schemas/             # Pydantic request/response (camelCase ở API)
├── services/
│   ├── access.py        # policy admin/owner/teacher/enrollment
│   ├── job_queue.py     # claim/recover background_jobs dùng chung
│   ├── content/         # course/module/lesson/slide/import
│   ├── analysis/        # analytics/export
│   ├── aoi/             # định nghĩa và generate AOI
│   ├── auth_flow.py     # token/cookie, refresh
│   ├── email_otp.py     # OTP đăng nhập sinh viên
│   ├── mailer.py        # gửi OTP qua SMTP
│   ├── media_access.py  # quyền tải PDF
│   ├── quiz.py          # ẩn/hiện đáp án, chấm điểm, hạn làm bài
│   ├── embedding*.py    # index RAG
│   ├── chat_context.py  # resolve lesson/quiz/attempt/session chat
│   ├── chat_payload.py  # payload/history gửi chatbot
│   ├── chat_transport.py# HTTP/SSE transport tới chatbot
│   ├── study_chat.py    # authorization + persistence + stream lifecycle
│   └── admin_db*.py     # read-only query, validation, serialization
│   └── admin_courses.py # admin phân công GV vào khóa (đồng chủ khóa)
```

Không còn bảng versioning nội dung. Sửa course/module/lesson/slide đã publish có
hiệu lực ngay; quiz đã bắt đầu giữ đề trong `quiz_attempts.quiz_snapshot`.

## Chạy

Docker (khuyến nghị):

```bash
docker compose up -d --build
```

Host:

```bash
cd backend
python -m venv .venv
.venv/bin/pip install -r requirements.txt -r requirements-dev.txt
.venv/bin/python -m uvicorn app.main:app --reload --port 8001
```

Backend đọc một file `.env` ở gốc repo. Các biến bắt buộc tối thiểu:
`DATABASE_URL` (host) hoặc `DATABASE_URL_DOCKER` (compose), `JWT_SECRET`,
`CORS_ORIGINS`, `AI_HTTP_URL`. Xem đầy đủ trong `.env.example` và
`app/core/config.py`.

## Worker và job

Tất cả job dùng bảng `background_jobs` với `kind`:

| Kind | Worker | Việc |
|---|---|---|
| `import_slides` | `content-worker` | convert PDF/PPTX/PPT/ODP → PDF, thay slides |
| `index_slides` | `embedding-worker` | gọi chatbot ingest/embedding |
| `analyze_lesson` | `worker` | quy đổi gaze, matching AOI, metrics |

Worker claim job bằng `FOR UPDATE SKIP LOCKED`. Claim/recovery dùng chung nằm ở
`services/job_queue.py`; payload và xử lý từng loại vẫn tách riêng. Job
`processing` quá stale được đưa lại queue cho tới `max_attempts`.

Hai target Docker:

| Target | Dùng cho | Nội dung |
|---|---|---|
| `api` | backend, worker, embedding-worker | FastAPI/runtime, không LibreOffice |
| `content-worker` | content-worker | thêm LibreOffice + fonts |

## Luồng chính

### Giáo viên

`/teacher/...` quản lý course/module/lesson/quiz/slide/student. Upload slide trả
`202 {jobId}`, frontend poll job import. Publish validate toàn bộ nội dung rồi
đổi `courses.status='published'`; không tạo snapshot.

### Học viên

1. `POST /api/learning-sessions` mở phiên học.
2. Mỗi slide/quiz tạo `content_views`; endpoint dùng tên domain
   `/presentations` và trả `presentationId`. Frontend gửi
   `clientPresentationId`/`enteredAt`; server cấp `sequence_no` và luôn tạo
   lượt mới khi vào lại slide, không ghi đè row cũ.
3. Lượt xem ngắn hơn `CONTENT_VIEW_MIN_DWELL_MS` vẫn được trả về mặc định
   (`includeShort=true`), chỉ gắn cờ `counted=false`. `includeShort=false`
   dùng cho bộ lọc tùy chọn.
4. Reader tự cấp `view_layouts` phía client (UUID + `layout_no`) và đính kèm
   `layouts` trong batch gaze đầu tiên dùng layout đó; `POST
   /api/presentations/{id}/layouts` chỉ còn cho bundle cũ. `slide_rect` phải là
   vùng ảnh PDF đã vẽ: lệch khỏi khung slide đã đo trả `422`
   `image_transform_mismatch`, trùng `layoutNo` nhưng khác hình học trả `409`
   `layout_conflict`.
5. Frontend batch gaze vào `POST /api/learning-sessions/{id}/gaze-batches`.
   Layout được upsert trong cùng transaction với sample nên đổi bố cục không
   ngắt ghi gaze.
6. Đóng phiên enqueue `analyze_lesson`.

Gaze thô (`viewport_x/y`, `event_time`) là bất biến. `slide_x/y`, `aoi_label`,
metrics là derived và có thể tính lại. `view_layouts` cũ có `slide_rect` sai
(canvas chưa paint) thì chạy `scripts/repair_view_layouts.py` (dry-run mặc
định) để dựng lại từ khung `slide` + kích thước trang PDF và enqueue phân tích
lại.

### Thiết lập cấp khóa học

`courses` giữ các cờ áp cho toàn khóa: `show_gaze_dot`, `show_camera_preview`,
`require_calibration`, `show_chatbot`, và bộ `slide_min_dwell_*` (bật/tắt, số
giây 1–600, hướng chặn `forward|backward|both`). Mỗi cờ có route PATCH riêng
dưới `/teacher/courses/{id}` (`/gaze-dot`, `/camera-preview`,
`/require-calibration`, `/chatbot`, `/slide-dwell`) và đều bump `updated_at`
để cache outline 60s bị bỏ qua. Giới hạn thời gian mỗi slide chỉ được reader
áp dụng (best-effort): backend không từ chối `presentations`/gaze vì lý do
này, và không ghi thêm dữ liệu nào.

### Chatbot

Backend lưu lịch sử `chat_sessions/chat_messages`, gọi chatbot nội bộ qua
`CHATBOT_URL` + `CHATBOT_INTERNAL_TOKEN`. SSE giữ transaction DB ngắn, không giữ
connection trong suốt thời gian stream.

### Đăng nhập sinh viên

Sinh viên dùng `POST /api/auth/otp/request` để nhận mã 6 số qua email trường
(`@st.neu.edu.vn`), sau đó `POST /api/auth/otp/verify` để nhận token/cookie.
OTP lưu dạng hash, hết hạn 15 phút, tối đa 5 lần nhập. Không còn Microsoft
OAuth/`oauth_accounts`.

### Admin

`/admin/...` quản lý user và truy vấn DB read-only qua `admin_reader`:
transaction read-only, statement/lock timeout, giới hạn dòng/response, không
đọc password/auth/OTP.

Admin cũng phân công giáo viên vào khóa qua `admin_courses.py`: thêm row
`course_teachers`/xoá row. Giáo viên được phân công là **đồng chủ khóa** —
`services/access.py:can_manage_course` trả `True` nên họ có toàn quyền như
`courses.owner_id` (sửa nội dung, publish, xoá khóa). Sau mỗi thay đổi phân
công, cache `course:access:<user>:<course>` bị xoá để quyền có hiệu lực ngay.

## API docs

Swagger ở `/docs`, OpenAPI ở `/openapi.json` khi backend chạy. Route module là
nguồn sự thật; tài liệu này chỉ mô tả nhóm chính để tránh lặp danh sách endpoint
bị lệch.

Frontend và backend dùng thống nhất `slideId`, `lessonId`, `presentationId`,
`layoutId`. Không có bảng `*_versions`. Xem `AGENTS.md` trước khi đổi contract.

## Database

- Schema generation 13, 24 bảng lõi.
- `001_baseline.sql` (generation 12) + `002_email_otp.sql` +
  `003_aoi_single_label.sql` + `004_content_view_aoi_stats.sql` +
  `005_current_viewport_only.sql`.
- Backend fail-fast nếu `app_metadata.schema_generation != '13'`.
- Không sửa migration đã áp; thay đổi mới phải là `006_...`.
- Cascade/FK là cơ chế xoá dữ liệu liên quan. File media local/R2 được dọn sau
  transaction DB.
- Từ điển bảng/ERD và quy ước schema: `AGENTS.md`.

## Lint và kiểm tra schema

```bash
# Từ root
./scripts/check.sh --full
./scripts/test_migrations.sh

# Trực tiếp
cd backend
.venv/bin/ruff check app
```

## Test

Fast test dùng PostgreSQL/Redis test thật, mock chatbot/LLM; chạy trong image
`backend-test` (dev deps), không cần venv host:

```bash
# Từ root
./scripts/test_backend.sh
make test-fast

# Một file cụ thể
./scripts/test_backend.sh tests/fast/test_quiz.py -q
```

Phạm vi hộp đen và nhóm `fast`/`smoke`: mục 2 `AGENTS.md`.

## Đối chiếu một ca thiếu gaze hoặc layout

Lấy `visitId` và khoảng giờ ca học trên đúng stack thu. So sánh lượt lỗi
với lượt bình thường cùng buổi. Dùng truy vấn chỉ đọc sau khi đặt biến psql
`visit_id` bằng UUID ca cần kiểm tra.

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '10s';

SELECT v.id AS presentation_id, v.started_at, v.ended_at, v.slide_id,
       s.viewport_width_px, s.viewport_height_px, v.analysis_status,
       l.layouts, g.raw_samples, g.ok_samples, g.no_face, g.offscreen,
       g.recording_errors, g.samples_with_layout
FROM learning_sessions s
JOIN content_views v ON v.session_id = s.id
CROSS JOIN LATERAL (
  SELECT count(*) AS layouts FROM view_layouts WHERE content_view_id = v.id
) l
CROSS JOIN LATERAL (
  SELECT count(*) AS raw_samples,
         count(*) FILTER (WHERE g.status = 'ok') AS ok_samples,
         count(*) FILTER (WHERE g.status = 'no_face') AS no_face,
         count(*) FILTER (WHERE g.status = 'offscreen') AS offscreen,
         count(*) FILTER (WHERE g.status = 'error') AS recording_errors,
         count(vl.id) AS samples_with_layout
  FROM gaze_samples g
  LEFT JOIN view_layouts vl ON vl.id = g.layout_id AND vl.content_view_id = v.id
  WHERE g.content_view_id = v.id
) g
WHERE s.course_visit_id = :'visit_id'::uuid
ORDER BY v.started_at, v.sequence_no;

ROLLBACK;
```

So sánh kết quả với `GET /teacher/visits/{visitId}/replay` và
`GET /teacher/visits/{visitId}/samples?contentViewId=...` bằng quyền giáo viên
sau TTL cache replay. API browser đi qua nginx với prefix `/api`. Nếu có
mẫu nhưng replay thiếu layout, dùng tọa độ viewport thô để đối chiếu. Nếu cả
DB và API đều có 0 dòng, lần theo kết nối WebSocket và ACK của batch.

- `429` ở nginx kèm `limiting connections` hoặc `limiting requests` xác định
  tầng proxy. Kiểm tra IP dùng chung và zone bị giới hạn, gồm `gaze_conn`.
- `gaze_batch_invalid` trong log backend ghi request ID, trường lỗi và mã
  validation. Ví dụ `uuid_parsing` ở `batchId` hoặc `layouts.*.id` chỉ ra
  browser đã gửi ID sai. So sánh với thông tin batch trong Console reader.
- Khi WebSocket mở được, dùng chênh lệch bộ đếm từ `/gaze/health` cùng CPU,
  GPU và kết quả từng client. Phản hồi `overloaded` hoặc `stale` và frame
  `superseded` làm giảm số mẫu ghi được. Bộ đếm mất khi tiến trình restart.

### Chốt ca hết hạn

Analysis worker kiểm tra mỗi 5 phút. Ca mất liên lạc 30 phút chuyển sang
`expired`. Heartbeat gửi mỗi phút khi tab hiển thị và batch gaze mới đã lưu
cũng có thể cập nhật hoạt động, tối đa một lần mỗi 30 giây qua đường ingest.
TTL của phiên bài học là 12 giờ. Các lượt còn mở chốt theo mốc gaze/layout
cuối đã ghi hoặc thời điểm bắt đầu lượt khi thiếu dữ liệu. Ca đã chốt hiển
thị **Hết hạn** trong Replay. Người học cũng có thể bấm **Kết thúc ca học** để
gửi batch còn chờ và đóng ca cùng các phiên còn mở.

`POST /api/presentations/{presentationId}/layouts` nhận `layoutId` (UUID,
tùy chọn). Reader lưu layout đầu tiên theo đường này kể cả khi chưa có mẫu.
Batch vẫn có thể ghi cùng UUID và hình học trong một transaction. Caller cũ
có thể bỏ trường này và dùng ID server cấp. UUID hoặc hình học xung đột trả
`409 layout_conflict`.

Để chốt ca lịch sử có kiểm toán, xem hướng dẫn trong `scripts/README.md`.
