# Frontend — Eyetracking

Next.js 16 App Router, React 19, TypeScript, Tailwind 4, TanStack Query.
Yêu cầu Node **>=20.19**; Docker image dùng Node 22 LTS.

## Chạy

Stack mặc định chạy Docker từ root repo:

```bash
docker compose up -d --build
```

Hot reload trên host:

```bash
cd frontend
npm install
npm run dev
# http://localhost:3000
```

Frontend đọc `.env` ở gốc repo. Khi chạy host:

```env
API_INTERNAL_URL=http://localhost:8001
GAZE_INTERNAL_URL=http://localhost:8000
NEXT_PUBLIC_API_URL=
NEXT_PUBLIC_GAZE_URL=http://localhost:8000
```

Để trống `NEXT_PUBLIC_*` nghĩa là browser dùng same-origin qua nginx/Next
rewrite.

FPS ghi gaze **không** phải biến môi trường frontend: backend cấu hình
`GAZE_FPS` và frontend đọc runtime qua `GET /api/config` (`gazeFps`, mặc định
15 khi lỗi/chưa tải).

## Lệnh

| Lệnh | Mục đích |
|---|---|
| `npm run dev` | Dev server cổng 3000 |
| `npm run build` | Production build |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run knip` | File/export/dependency thừa |

## Cấu trúc

```text
app/                    # Route/layout; page chỉ composition
components/
├── account/            # đăng nhập, đổi mật khẩu
├── admin/              # quản trị: nâng cấp GV, phân công GV, database console
├── assistant/          # chat panel, citation, markdown
├── calibration/        # UI calibration dùng chung
├── layout/             # app shell/sidebar/topbar
├── pdf/                # lazy PDF.js page
├── quiz/               # làm/chữa/soạn quiz
├── reader/             # khung reader dùng chung giáo viên/học viên
├── student/            # preflight, learning reader
├── teacher/             # course workspace, content editor, AOI
└── ui/                 # primitives
hooks/                  # hook dùng chung nhiều feature
lib/
├── api/                # transport + request/response mapping
├── aoi/                # geometry/measure/color helpers
├── types/              # domain types dùng chung
├── query-keys.ts       # nguồn query key duy nhất
├── gaze-queue.ts       # IndexedDB queue
└── gaze-sender.ts      # flush/retry idempotent
```

Quy ước:

- Route không chứa business logic lớn.
- Component không tự gọi `fetch` nếu đã có `lib/api` + hook TanStack Query.
- Hook chỉ dùng một feature đặt cạnh feature; `hooks/` chỉ chứa hook dùng chung.
- Query key lấy từ `lib/query-keys.ts`.
- Pure helper tách riêng để dễ bổ sung test khi bộ test được viết lại.

## Routes chính

| Route | Khu vực |
|---|---|
| `/` | Landing |
| `/account/login`, `/account/register`, `/account/change-password` | Auth; đăng nhập/tạo tài khoản bằng Outlook + OTP |
| `/student` | Dashboard học viên |
| `/student/courses/[courseId]` | Learning reader slide/quiz |
| `/student/courses/[courseId]/calibrate`, `/prepare` | Calibration/preflight |
| `/student/profile` | Hồ sơ |
| `/teacher` | Danh sách khóa |
| `/teacher/courses/[courseId]` | Workspace giáo viên 5 tab |
| `/teacher/profile` | Hồ sơ giáo viên |
| `/admin` | Quản trị: nâng cấp giáo viên + phân công giáo viên (`?tab=assignment`) |
| `/admin/profile` | Hồ sơ admin |
| `/admin/database` | Truy vấn DB read-only |

## Gaze flow phía client

1. `useGazeTracker` xin webcam, gửi frame theo `GAZE_FPS` (backend trả qua
   `/api/config`, mặc định 15) qua WebSocket `/gaze`.
2. Frame protocol v2 gồm header JSON + JPEG; metadata có presentation/layout.
3. `ReaderContent` tạo `content_view` theo slide/quiz.
4. `useAoiSnapshot` đo DOM và tự cấp `view_layout` (UUID do client sinh) khi
   hình học đổi; không gọi API riêng — định nghĩa layout được đính kèm batch
   gaze đầu tiên dùng nó (`layouts` trong `gaze-batches`) để backend upsert
   trong cùng transaction với sample.
5. Gaze point gom batch 1,5 giây hoặc 40 sample; gửi backend.
6. Batch được persist IndexedDB trước khi POST; retry giữ nguyên
   `batchId`/payload để backend dedup. Lỗi 4xx (trừ 408/425/429) bỏ batch thay
   vì retry vô hạn.
7. `useDisplayGuard` chặn/không ghi gaze khi phát hiện zoom trình duyệt hoặc
   fullscreen ở trang calibration/reader.
8. Resize/mở chat **không** tạm dừng ghi gaze: buffer được flush ngay trước khi
   layout mới được cấp nên sample đang giữ vẫn mang layout cũ, không có khoảng
   trống 0,5–1 giây. Gaze được quy đổi từ viewport lúc calibration sang
   viewport hiện tại khi resize/move cửa sổ. Mở/đóng chat đổi `layoutKey` và
   mutation bên trong `[data-aoi="chatbot"]` bị bỏ qua để chat stream theo từng
   token không sinh layout rác; skeleton chat phải giữ `data-aoi="chatbot"`.
9. Khi WebSocket gaze trả `no_face` liên tục 3 giây, banner cảnh báo nổi dưới
   tiêu đề bài học hoặc quiz. Banner tự ẩn khi nhận diện lại, tab bị ẩn, kết
   nối dừng hoặc quá 2,5 giây chưa có kết quả nhận diện mới. Banner hoạt động
   cả khi ẩn xem trước camera và người học vẫn thao tác được.

Bất biến:

- Toạ độ gaze chuẩn hóa `[0,1]` theo viewport hiện tại; layout cũng ở cùng
  hệ toạ độ. Không còn `original-v1`/`visible_rect`.
- Snapshot `[data-aoi]` chỉ chứa phần tử **đang nhìn thấy**: bỏ phần tử ẩn
  (`display`/`visibility`/`opacity` thấp) và phần tử bị khung cuộn của
  ancestor cắt mất, để replay không vẽ vùng người học không hề thấy.
- `slide_rect` là vùng ảnh PDF **đã vẽ**: chỉ lấy từ `data-pdf-width/height`
  do `PdfPage` báo lên container hoặc canvas có `data-pdf-painted="1"`. Canvas
  chưa paint có rect mặc định 300×150 và từng làm replay vẽ slide bé tí.
- Không ghi sample khi presentation/layout chưa sẵn sàng.
- Không ghi sample khi display guard đang chặn.
- Đổi slide/layout phải flush batch cũ trước.
- Cleanup phải đóng WebSocket, camera và timer.
- UI không hardcode pixel cho tọa độ gaze.

## Learning reader và quiz

- Slide PDF render bằng PDF.js theo `page_number`.
- Quiz config nằm trong `lessons.quiz_config`; API dùng `lessonId` hiện hành.
- Làm lại quiz giữ lịch sử attempt; attempt `submitted` dùng `quiz_snapshot`.
- Chat panel nhận attempt/assignment context; chế độ `hint` trước nộp,
  `review` sau nộp.
- Cờ cấp khóa `showChatbot` tắt thì reader không render nút/panel "Trợ lý";
  backend vẫn chặn `/api/courses/{id}/chat/*` với `403`.
- Camera preview: overlay nhỏ kéo được (lưu vị trí trong `localStorage`), dùng
  chung `MediaStream` của `useGazeTracker` nên không mở thêm camera; chỉ hiện
  khi khoá bật `showCameraPreview` và đang có stream. Overlay render ngoài
  `ReaderFrame`/`[data-aoi]` nên không vào layout snapshot hay AOI.
- Cờ cấp khóa `slideMinDwellEnabled` buộc sinh viên ở lại mỗi slide ít nhất
  `slideMinDwellSeconds` giây (1–600) rồi mới được chuyển theo
  `slideMinDwellScope` (`forward`/`backward`/`both`). `useSlideDwell` đếm
  wall-clock khi tab hiển thị (chuyển tab thì dừng) và reset mỗi lần vào slide;
  cổng áp cho nút Trước/Sau, phím mũi tên, citation của trợ lý và "Bài tiếp
  theo", nhưng **không** chặn outline. Quiz không áp dụng. Đây là ràng buộc
  best-effort phía reader, không ghi DB và không đổi luồng gaze/AOI.

## Teacher workspace

`/teacher/courses/{id}?tab=...`:

| Tab | Nội dung |
|---|---|
| Nội dung | chương/bài/quiz, upload slide, thứ tự item |
| Thông tin | tên/mô tả/thiết lập khóa học/publish/archive/delete |
| Cài đặt | gaze dot, bắt buộc calibration, xem trước camera |
| Học viên | ghi danh, tiến độ |
| Vùng phân tích | AOI slide/UI, autosave |

Slide upload chỉ trả job ID; UI poll trạng thái import/index. Replace tài liệu
xoá slide cũ và cascade gaze/AOI tương ứng.

AOI editor:

- dùng chung `ReaderFrame` với học viên;
- khung reader cố định: slide co vừa vùng nội dung, không cuộn dọc; nút
  Trước/Sau là footer ngoài slide;
- quiz không cuộn toàn khung; chỉ danh sách đáp án/review cuộn nội bộ khi dài;
- slide AOI lưu trong `aois`, UI schema `reader-v1`;
- giáo viên tự đặt nhãn slide dạng `AOI_THANHCHAT`, `AOI_BANGBIEU`… (regex
  `^AOI_[A-Z0-9_]{1,60}$`, unique trong slide); nhãn mặc định là `AOI_n`;
- UI dùng tên vùng (ví dụ “Mục lục”, “Thanh chat”);
- worker gắn một nhãn duy nhất: `SLIDE_<label>` / `SLIDE_NO_LABEL` hoặc tên UI /
  `UI_NO_LABEL`;
- không còn nút “Tạo lại gợi ý” hay sinh vùng từ PDF;
- nút thùng rác xóa hẳn vùng; “Bỏ đánh dấu” giữ vùng để bật lại;
- thay đổi tự lưu; đổi slide phải flush/không gửi nhầm context;
- không có publish AOI riêng.

Tab Trực quan hoá (replay):

- bố cục desktop một màn hình: danh sách ca / dòng thời gian / thống kê AOI thu
  gọn hai bên, slide chiếm phần lớn diện tích; stage tự đo vùng trống để vừa
  khít (không cuộn trang);
- bộ lọc chỉ còn khoảng thời gian + học viên; chọn ca giữ state cục bộ và ghi
  URL bằng `history.replaceState` (không `router.push`) để không reload trang;
- chỉ vẽ vùng giao diện suy ra từ `view_layouts.elements` của đúng layout đang
  xem; vùng không active chỉ còn viền, vùng đang nhìn mới tô nền, nhãn mặc
  định chỉ hiện ở vùng đang nhìn;
- layout do bundle cũ ghi không có `elements` → `hasUiSnapshot=false`, UI hiện
  ghi chú "Không có snapshot vùng giao diện" thay vì vẽ vùng suy diễn;
- AOI UI legacy dạng rect tuyệt đối (không `selector`/`anchor`) bị bỏ; xoá
  hẳn bằng `scripts/prune_legacy_ui_aois.py`.

## Chatbot

- SSE `status → citations → token → done`.
- Citation map sang slide/PDF trong reader.
- Backend là nguồn lịch sử chat; frontend không giữ checkpointer.
- Markdown/math/citation nặng được lazy-load cùng panel chat.

## Kiểm tra trước merge

```bash
npm run lint
npm run typecheck
npm run knip
npm run build
```

Bộ test frontend (Vitest/Playwright) đang được viết lại; khi có test sẽ bổ sung
lệnh chạy tại đây.

Reader ghi layout đầu tiên sau khi PDF đã paint. Cảnh báo thu điểm nhìn theo
lượt xem cho biết khi thiếu kết quả, chưa xác nhận batch hoặc chưa nhận diện
được khuôn mặt. Sinh viên có thể bấm **Kết thúc ca học** để gửi dữ liệu còn
chờ và nhận xác nhận trước khi về danh sách khóa học.
