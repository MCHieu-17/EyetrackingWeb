# AGENTS.md — EyeLearning

Chỉ chứa ràng buộc và bẫy dễ mắc; kiến trúc/cài đặt/API xem `README.md`,
`backend/README.md`, `db/README.md`, `scripts/README.md`. `docs/` và `benchmarks/`
là local-only (gitignore, không có trên GitHub).

## 0. Bất biến dữ liệu

- 24 bảng lõi cố định (gồm `app_metadata`); không thêm bảng/versioning, không
  `Base.metadata.create_all()`.
- Migration đã áp là bất biến: thêm file kế tiếp (`011_` → `012_...`), chạy
  `docker compose run --rm migrate`, không `psql -f`; backend fail-fast nếu
  `schema_generation != '13'`.
- `presentationId` = `content_views.id`; `gaze_samples.viewport_x/y` là nguồn duy nhất
  map AOI (`slide_x/y`, `aoi_label`, metrics, heatmap là derived). Mỗi sample đúng một
  `aoi_label`: `SLIDE_<label>`/`SLIDE_NO_LABEL` hoặc tên UI/`UI_NO_LABEL`.
- Sửa nội dung publish áp dụng ngay; quiz dùng `quiz_attempts.quiz_snapshot`.
- `DEVICE`, `UNIGAZE_MODEL`, `EMBEDDING_*` khai báo tường minh; `slides.embedding` là
  `vector(1024)`.
- Không commit `.env`, `stack.env`, token, backup, media, symlink (`120000`); không
  `docker compose down -v`, không prune volume.

## 1. Ranh giới code

- `api/routes/` mỏng: transport + validation; logic `services/`, bảng `models/`, schema
  camelCase `schemas/`. Route teacher/admin không prefix `/api` trong backend; browser
  gọi `/api/teacher|admin/...` được rewrite.
- `services/gaze/` chỉ calibration/WS/frame; backend mới ghi DB. `services/chatbot/` chỉ
  đọc view outline + cột index `slides`.
- `layout_guard.py`/`aoi_regions.py` dùng chung ingest/replay/repair. Frontend gọi API
  qua `lib/api/`, render PDF bằng PDF.js.

## 2. Gotcha gaze → AOI → metrics

- `tracked_duration_ms` cộng gap `0..max(250, ceil(3000/GAZE_FPS))`; `dwell_ms` là wall
  time. `CONTENT_VIEW_MIN_DWELL_MS` chỉ lọc, không cắt dữ liệu trả về.
- `aoi_label` NULL với sample lỗi; `status='ok'` bắt buộc có `viewport_x/y`.
- `view_layouts` chỉ viewport hiện tại; `coordinateSpace='original-v1'` bị `409`; không
  thêm `original_viewport_*`, `visible_rect`.
- `slide_rect` là vùng PDF đã vẽ (canvas `data-pdf-painted="1"`); sai ⇒ `422
  image_transform_mismatch`, cùng `layoutNo` khác hình học ⇒ `409 layout_conflict`.
- Reader cấp layout (UUID + `layout_no`), backend upsert cùng transaction với batch.
- Banner khuôn mặt dùng tín hiệu WebSocket `no_face` liên tục 3 giây, độc lập
  presentation/layout; đặt ngoài luồng bố cục để hiện/ẩn không dịch PDF hay quiz.
- Heatmap/summary chỉ tin view `ready` + `gaze-metrics-v8` + grid 24×24; sai ⇒ stale.
  Sửa/xoá AOI/layout ⇒ enqueue `analyze_lesson`, không xoá gaze thô.
- Replay đếm mẫu thô độc lập layout; thiếu layout thì PDF theo tỷ lệ trang, toạ độ thô
  chỉ trong bảng mẫu. Tab Trực quan hoá dùng `history.replaceState`, không
  `router.push/replace`.
- Gaze token HMAC 15 phút, verify offline bằng `GAZE_TOKEN_SECRET`; tab 2 nhận `409
  gaze_session_active`.

## 3. Nghiệp vụ dễ làm sai

- Publish validate (chương/bài, slide, `index_status='ready'`, media `ready`, quiz) rồi
  mới đổi `courses.status`; `PATCH /teacher/lessons/{id}/quiz` published cũng publish.
- `course_teachers` là đồng chủ khoá như `owner_id`; chỉ admin gán/bỏ.
- Quiz: `attempt_no=max+1`; lượt `in_progress` quá hạn bị `expired` tại request; mở lượt
  mới chỉ khi `allowRetry=true`, ngược lại `409` + `code`.
- `show_chatbot=false` ⇒ ẩn trợ lý, `/chat/access` allowed=false, route chat `403`;
  `quiz_config.allowChatbot` độc lập.
- `slide_min_dwell_*` (1–600s, `forward|backward|both`) chỉ reader áp best-effort, chặn
  điều hướng/citation nhưng không chặn outline; backend không chặn presentation.
- OTP HMAC-SHA256(email:code), 6 số, TTL 15', 5 lần, resend 60s; thiếu SMTP ⇒ `503`.
  Local HTTP đặt `COOKIE_SECURE=false`.

## 4. Kiểm tra trước khi kết thúc

| Sửa gì | Chạy gì |
|---|---|
| schema/migration | `./scripts/test_migrations.sh` + `./scripts/test_backend.sh` |
| cascade/FK/metrics/AOI, gaze/WS/layout | `./scripts/test_backend.sh` (+ `./scripts/test_gaze.sh fast`) |
| chatbot ingest/query/SSE | `./scripts/test_chatbot.sh fast` |
| frontend API/luồng | `./scripts/e2e.sh` (`E2E_CHAT=1` nếu đổi chat) |
| hiệu năng (local-only) | `./benchmarks/run_all.sh --only <nhóm> --quick` |

Luôn `make check` + `make test-fast`; `make test-smoke` khi có stack/GPU/LLM. Bộ test hộp
đen là lưới an toàn: sửa test cùng thay đổi, không xoá test hay nới assertion. Ghi rõ
phần chưa kiểm tra được.

## 5. Quy tắc sửa code

- Refactor giữ nguyên hành vi (I/O, status, side effect, thứ tự ghi DB). Đổi API
  contract: báo trước + cập nhật FE/schema/tài liệu.
- Chỉ sửa trong phạm vi task, không đổi format cả file; không thêm lib chưa duyệt.
- Sửa env/compose ⇒ cập nhật `.env.example` + `deploy/portainer/stack.env.example`;
  `.env` đổi thì `docker compose up -d --force-recreate <service>`.
- Sửa hành vi người dùng ⇒ cập nhật README tương ứng + file này.
- Lệch tài liệu: đọc migration/model/route trước, code thắng README.

- Ca mất liên lạc 30 phút chuyển `expired` qua analysis worker mỗi 5 phút.
  Khóa ca trước khóa phiên trên đường ghi và chốt. Mốc kết thúc khi hết hạn
  dựa trên hoạt động đã ghi. Sửa ca lịch sử bằng dry-run và backup theo
  `scripts/README.md`.
- Reader lưu layout đầu tiên ngay khi đo được, dùng cùng UUID/hình học với
  ingest batch. Ca thu có thể có layout dù chưa có mẫu. Nút **Kết thúc ca học**
  chờ batch còn gửi được và xác nhận API trước khi rời reader.
