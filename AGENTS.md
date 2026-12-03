# AGENTS.md — EyeLearning

File này chỉ chứa ràng buộc và lỗi dễ mắc. Kiến trúc, cổng, `.env`, seed/reset,
deploy, benchmark nằm ở `README.md`, `backend/README.md`, `db/README.md`,
`scripts/README.md`, `benchmarks/README.md`, `docs/gaze/`.

## 0. Bất biến

- 24 bảng lõi cố định (gồm `app_metadata`; không tính `schema_migrations` và
  view `v_*`). Không thêm `*_versions`, `course_version_items`,
  `slide_documents`, `gaze_batches`, `aoi_sets`, `aoi_hits`, `analysis_runs`,
  `presentation_metrics`, `oauth_accounts`, `quiz_specs`.
- Migration đã áp là bất biến: thêm file kế tiếp trong `db/migrations/`
  (`011_...sql`), không sửa file cũ, không dùng `Base.metadata.create_all()`.
  Chạy bằng `docker compose run --rm migrate` / `db/migrate.sh`, không `psql -f`
  từng file. Backend fail-fast nếu `app_metadata.schema_generation != '13'`.
- `presentationId` là `content_views.id` — một lượt xem slide/quiz, không phải
  version.
- `gaze_samples.viewport_x/y` là nguồn duy nhất để map AOI. `slide_x/y`,
  `aoi_label`, metrics, `heatmap_grid`, `aoi_stats` đều là derived, được phép
  tính lại — đừng coi chúng là sự thật.
- Mỗi sample đúng **một** `aoi_label`: `SLIDE_<label>` / `SLIDE_NO_LABEL`, hoặc
  tên UI AOI / `UI_NO_LABEL`. Không lưu nhiều nhãn, không cộng container.
- Sửa nội dung đã publish áp dụng ngay; quiz đã bắt đầu đọc đề từ
  `quiz_attempts.quiz_snapshot`, không có bản draft/published song song.
- `DEVICE`, `UNIGAZE_MODEL`, `EMBEDDING_*` phải đặt tường minh trong
  `.env`/`stack.env`; không thêm default trong code/compose.
  `slides.embedding` là `vector(1024)` — đổi chiều cần migration + reindex.
- Không commit `.env`, `deploy/portainer/stack.env`, tunnel token, backup,
  media hay symlink (Git mode `120000`). Không `docker compose down -v`,
  không prune volume.
- Bộ test hộp đen là lưới an toàn: hành vi đổi có chủ đích thì sửa test trong
  cùng thay đổi; không xoá test hay nới assertion để làm xanh CI.

## 1. Ranh giới code

- `backend/app/api/routes/`: transport + validation, giữ mỏng. Logic ở
  `services/`, ánh xạ bảng ở `models/`, Pydantic camelCase (`CamelModel`) ở
  `schemas/`.
- Route module là nguồn sự thật của API; đừng suy endpoint từ tài liệu. Route
  teacher/admin không có prefix `/api` trong backend; browser gọi
  `/api/teacher|admin/...` và được rewrite bỏ prefix, các `/api/*` khác giữ
  nguyên.
- `services/gaze/` chỉ calibration/WebSocket/frame; backend mới ghi DB.
  `services/chatbot/` chỉ đọc view outline + đọc/ghi cột index trên `slides`.
- `frontend/` gọi API qua `lib/api/`, render PDF bằng PDF.js, không truy cập DB.
- `backend/app/services/layout_guard.py` và `aoi_regions.py` là nguồn duy nhất
  cho heuristic hình học layout và geometry UI AOI — dùng chung bởi ingest,
  replay và script repair; sửa một nơi là sửa cho cả ba.

## 2. Gotcha gaze → AOI → metrics

- Hai loại thời lượng khác nhau: `tracked_duration_ms` cộng gap giữa sample hợp
  lệ (`0 <= gap <= max(250, ceil(3000 / GAZE_FPS))`); `dwell_ms` tính theo wall
  time khi đọc. `CONTENT_VIEW_MIN_DWELL_MS` chỉ phân loại/lọc, không cắt dữ
  liệu trả về mặc định.
- `aoi_label` được NULL với sample lỗi; sample `status='ok'` bắt buộc có
  `viewport_x/y`, status khác bắt buộc NULL.
- `view_layouts` chỉ lưu hệ viewport hiện tại. `coordinateSpace='original-v1'`
  bị từ chối `409`; không thêm lại `original_viewport_*`, `coordinate_space`,
  `visible_rect`.
- `slide_rect` là vùng ảnh PDF **đã vẽ**, lấy từ `data-pdf-width/height` hoặc
  canvas `data-pdf-painted="1"` (rect 300×150 mặc định của canvas chưa paint
  từng làm replay vẽ slide bé tí và map sai). Hình học sai ⇒ `422`
  `image_transform_mismatch`; cùng `layoutNo` khác hình học ⇒ `409`
  `layout_conflict`.
- Reader tự cấp layout (UUID client + `layout_no`) và gửi kèm batch gaze;
  backend upsert `view_layouts` trong cùng transaction với sample.
  `POST /presentations/{id}/layouts` chỉ còn cho bundle cũ.
- Heatmap/tổng hợp chỉ tin view `ready` + `analysis_version = gaze-metrics-v8`
  + grid đủ 24×24; sai thì đánh stale. Sửa/xoá AOI hoặc layout ⇒ enqueue
  `analyze_lesson`, không xoá gaze thô.
- Replay đếm mẫu thô độc lập với layout. Khi thiếu layout, PDF xem trước
  theo tỷ lệ trang và tọa độ thô chỉ hiển thị trong bảng mẫu. Layout và batch
  dùng chung bộ sinh UUID, kể cả khi thiếu `crypto.randomUUID`.
- Tab Trực quan hoá giữ ca đang chọn trong state cục bộ và đồng bộ URL bằng
  `history.replaceState`; không dùng `router.push/replace` khi chọn ca (tránh
  RSC round-trip và unmount player/PDF). Deep link `?visitId=` vẫn được đọc một
  lần khi mở tab.
- Gaze token HMAC 15 phút, ký ở backend và verify offline bằng
  `GAZE_TOKEN_SECRET`; mỗi tài khoản chỉ một phiên gaze, tab thứ hai nhận
  `409 gaze_session_active`. Display guard chỉ là best-effort.

## 3. Nghiệp vụ dễ làm sai

- Publish chỉ đổi `courses.status` sau khi validate (chương/bài, slide,
  `index_status='ready'`, media `ready`, quiz hợp lệ). `PATCH
  /teacher/lessons/{id}/quiz` với `status='published'` cũng publish course nên
  có thể thất bại.
- `course_teachers` là **đồng chủ khoá**: GV được phân công có toàn quyền như
  `courses.owner_id`; chỉ admin gán/bỏ.
- Quiz: `attempt_no = max + 1`; lượt `in_progress` quá hạn bị đánh `expired`
  ngay tại request; mở lượt mới chỉ khi `allowRetry=true`, ngược lại `409` kèm
  `code`.
- `courses.show_chatbot` tắt ⇒ reader ẩn trợ lý, `/chat/access` trả
  `allowed=false`, các route chat trả `403`; `quiz_config.allowChatbot` là cờ
  độc lập.
- `courses.slide_min_dwell_*` (bật/tắt, 1–600 giây, hướng
  `forward|backward|both`) chỉ reader áp dụng best-effort: reset đồng hồ mỗi
  lần vào slide, dừng khi tab ẩn, chặn nút/phím/citation/"Bài tiếp theo"
  nhưng không chặn outline; không ghi gaze, backend không chặn presentation.
- OTP lưu `HMAC-SHA256(email:code)`, một challenge active/email, 6 số, TTL 15
  phút, 5 lần nhập, resend 60 giây; thiếu SMTP ⇒ `503`. Local HTTP phải đặt
  `COOKIE_SECURE=false`.

## 4. Kiểm tra trước khi kết thúc

| Sửa gì | Chạy gì |
|---|---|
| schema/migration | `./scripts/test_migrations.sh` + `./scripts/test_backend.sh` |
| cascade/FK/metrics/AOI | `./scripts/test_backend.sh` |
| gaze service/WS/layout | `./scripts/test_backend.sh` + `./scripts/test_gaze.sh fast` (smoke nếu đổi model) |
| chatbot ingest/query/SSE | `./scripts/test_chatbot.sh fast` (smoke nếu đổi ingest/LLM) |
| frontend API/luồng | `./scripts/e2e.sh` (`E2E_CHAT=1` nếu đổi chat) |
| hiệu năng backend/DB/gaze/chatbot | `./benchmarks/run_all.sh --only <nhóm> --quick` |

Luôn chạy `make check` + `make test-fast`; `make test-smoke` khi có stack/GPU/
LLM. Ghi rõ phần chưa kiểm tra được vì thiếu môi trường.

## 5. Quy tắc sửa code

- Refactor giữ nguyên hành vi: input → output, status code, side effect, thứ tự
  ghi DB. Đổi API contract thì báo trước và cập nhật FE + schema Pydantic + tài
  liệu cùng thay đổi.
- Chỉ sửa trong phạm vi task; không dọn dẹp ngoài phạm vi, không đổi format cả
  file. Không thêm thư viện ngoài khi chưa duyệt; ưu tiên lib đã có.
- Sửa env/compose ⇒ cập nhật `.env.example` + `deploy/portainer/stack.env.example`
  (không thêm default cho model local). Sửa `.env` phải
  `docker compose up -d --force-recreate <service>`.
- Sửa hành vi người dùng ⇒ cập nhật `README.md`/`backend/README.md` và mục
  tương ứng trong file này; không tạo lại `DB.md`.
- Lệch tài liệu: đọc migration/model/route trước, code thắng README.
- Đang ở opencode plan mode mà cần người dùng chốt lựa chọn thì gọi tool
  `question` ngay lúc phát sinh, nêu khuyến nghị kèm hệ quả; không hỏi điều đã
  đọc được trong repo.
