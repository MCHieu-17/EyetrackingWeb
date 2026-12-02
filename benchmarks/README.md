# Benchmark hiệu năng EyeLearning

Bộ đo dùng production build trên Compose project `eyelearning-bench`, database
`eyetracking_bench`, Redis riêng và fixture tổng hợp. Kết quả mỗi lần chạy nằm
trong `benchmarks/results/<run-id>/`. Baseline dùng để đối chiếu được lưu trong
[`benchmarks/baseline/`](baseline/README.md).

## Chạy và đối chiếu

```bash
./benchmarks/preflight.sh
./benchmarks/run_all.sh --quick --scale tiny
./benchmarks/run_all.sh --profile single --scale baseline --repeats 3 --run-id before-refactor
```

Lệnh đầy đủ đo tuần tự ba lượt độc lập. Runner tạo lại logical database
`eyetracking_bench`, làm sạch Redis benchmark, áp migration qua Compose và
seed lại mỗi lượt. Chạy cùng cấu hình trên cùng máy cho cả hai revision ứng
dụng. Chờ máy rảnh trước khi bắt đầu đo và giữ nguyên model, provider, dữ
liệu, phiên bản trình duyệt và môi trường Docker.

```bash
python3 benchmarks/report/promote.py --run-dir benchmarks/results/before-refactor
./benchmarks/run_all.sh --profile single --scale baseline --repeats 3 --run-id after-refactor
python3 benchmarks/report/compare.py \
  --baseline benchmarks/baseline/<UTC>-baseline \
  --after benchmarks/results/after-refactor \
  --out benchmarks/results/after-refactor/comparison.md
```

`promote.py` yêu cầu ba lượt hợp lệ và lưu các artifact cần đối chiếu vào một
thư mục mới. `compare.py` trả mã 1 nếu cấu hình thay đổi, số đo thiếu hoặc
phép đo có vấn đề. Báo cáo vẫn được ghi để chẩn đoán.

| Tùy chọn | Cách dùng |
|---|---|
| `--quick --scale tiny` | Kiểm tra tích hợp và tải ngắn trước lần đo đầy đủ |
| `--only backend,db` | Chỉ đo backend/DB và tự chuẩn bị dữ liệu |
| `--only frontend`, `--only gaze`, `--only chatbot` | Đo độc lập nhóm cần chẩn đoán |
| `--keep` | Giữ stack benchmark đang chạy sau lần đo |
| `--skip-seed --run-id <id>` | Tái dùng DB, fixture và run đã giữ bằng `--keep` |
| `--only report --run-id <id>` | Tạo lại báo cáo từ artifact hiện có |
| `--profile prod`, `--scale stress` | Đo thêm cấu hình nhiều replica hoặc dữ liệu lớn |

## Phạm vi và số đo

- **Backend/DB** đo k6 qua backend trực tiếp (8101) và gaze batch qua nginx
  (3100). Tải chuẩn qua nginx gồm 30 tài khoản và cookie affinity riêng. Ghi
  latency, throughput, tỷ lệ lỗi, query/request, EXPLAIN và probe worker,
  export, retention. Smoke tiny giảm mức tải theo số tài khoản seed.
- **Frontend** đo bundle gzip, Lighthouse desktop/mobile, thời gian đến canvas
  PDF đã paint và capture phía browser. Báo cáo Lighthouse kiểm tra URL đích.
  Dùng `BENCH_SCREENSHOTS=1` khi cần ảnh desktop/mobile để review giao diện.
- **Gaze** đo stage latency, WebSocket RTT, FPS và drop theo mức tải. Luồng
  HTTP/WS dùng token ngắn hạn do backend cấp cho các tài khoản benchmark.
- **Chatbot** đo SSE trực tiếp và qua backend, TTFT, thời gian hoàn tất, lỗi,
  citation được xác minh, recall@k và throughput ingest. Provider nhận fixture
  tổng hợp. Lần đo đầy đủ dùng LLM/VLM và embedding đã cấu hình cho stack.

`summary.json` và `summary.md` ghi median, min–max và số lượt có giá trị đo
cho từng metric. Metadata ghi cấu hình tải, tool, phần cứng, model/provider,
Git SHA, dấu vân tay mã nguồn/harness, cùng hash và row count của fixture.
Các nhóm ghi raw artifact trong `repeat-1/`, `repeat-2/`, `repeat-3/`.

## Môi trường

Dùng Docker Compose, Python, Node, Chromium của Playwright, jq và Lighthouse.
k6 chạy qua Docker image `grafana/k6:0.57.0` theo mặc định. Stack benchmark dùng
các volume weights của môi trường local. Nginx nghe tại `127.0.0.1:3100`, backend
tại 8101, chatbot tại 8102, PostgreSQL tại 5436 và Redis tại 6380.

`results/` chứa artifact tạm, gồm fixture, build frontend và credentials dưới
`.runtime/`. Benchmark standalone và các phép đo độ chính xác gaze dùng các
script trong `gaze/`; lịch sử nguồn dữ liệu nghiên cứu nằm trong
[tài liệu gaze](../docs/gaze/README.md).
