# Performance — AI Pedagogical Service (mock)

Ngày đo: 30/11/2026. Dữ liệu gốc: [`services/ai-service/loadtest/results/2026-11-30/`](../../../services/ai-service/loadtest/results/2026-11-30/) (15 file JSON, mỗi file ghi đủ điều kiện chạy). Công cụ: [`services/ai-service/loadtest/run.py`](../../../services/ai-service/loadtest/run.py).

**Phạm vi của số đo:** tất cả chạy với `MOCK_AI=true`, nên chỉ đo chi phí của chính service (đọc body, JSON Schema, agent, bộ lọc gợi ý, middleware). Số này **không** nói gì về độ trễ hay quota của Gemini. Khi gọi model thật, thời gian chờ model lấn át phần còn lại (số đo live ở mục 5).

## 1. Điều kiện thực nghiệm

| Hạng mục | Giá trị |
|---|---|
| Máy | Laptop macOS arm64, Docker Desktop 29.4 |
| Server | Container `ai-perf` từ image của `services/ai-service`, `--cpus 2 --memory 1g`, uvicorn, `MOCK_AI=true` |
| Client | `loadtest/run.py` (Python asyncio, httpx2) chạy **trên cùng máy**, tranh CPU với VM của Docker |
| Workload | `POST /internal/ai/analyze-complexity`, body 1077 byte (mẫu T12: LIS O(N²), 4 tier timings) |
| Kiểu tải | Closed loop (vòng kín): 50 client đồng thời, mỗi client gửi request mới ngay khi nhận xong request trước |
| Thời gian | Warm-up 5 s (bỏ), đo 15 s |
| Lặp lại | 5 vòng, xen kẽ ba cấu hình (trước → sau/1 worker → sau/2 worker), khởi động lại container trước mỗi lần chạy |
| Commit | Image server: trước `625a9f3`, sau `2658b04` (ghi trong `note`). Trường `conditions.commit` trong JSON là commit của script load test |

## 2. Kết quả (trung vị của 5 lần; giá trị trong ngoặc là min–max)

| Cấu hình | Throughput (rps) | p50 (ms) | p95 (ms) | p99 (ms) | Lỗi |
|---|---|---|---|---|---|
| Trước: 1 worker | 1183 (921–1243) | 39,9 (38,6–52,9) | 55,6 (51,6–76,5) | 62,4 | 0% |
| Sau: cache schema, 1 worker | 1192 (1115–1226) | 39,1 (38,3–43,3) | 55,7 (52,3–63,2) | 65,9 | 0% |
| Sau: cache schema, 2 worker | 1814 (1795–2036) | 24,5 (15,8–27,6) | 46,0 (34,4–54,4) | 65,5 | 0% |

Lần đo sơ bộ trước đó (1 CPU, 1 worker; không lưu file kết quả) cho cùng hiện tượng: throughput dừng ở khoảng 1000 rps, latency tăng gần tuyến tính theo số client đồng thời (p50 1,9 ms ở c=1; 10,6 ms ở c=10; 49,4 ms ở c=50).

## 3. Vấn đề hiệu năng và cải tiến

**Vấn đề:** service chạy **một process uvicorn**, mỗi request tốn khoảng 1 ms CPU (đo bằng cProfile trong process, không lưu file: JSON Schema khoảng 0,4 ms, phần còn lại là parse JSON, dựng prompt, bộ lọc gợi ý, middleware). Khi CPU của process đó bão hoà, request phải xếp hàng, nên throughput dừng ở khoảng 1,2k rps và latency tăng theo số client (closed loop: latency trung bình ≈ 50 / throughput).

**Hai thay đổi đã thử:**
1. **Cache output schema** (bỏ `deepcopy` schema ở mỗi request). Kết quả: **không cải thiện đo được.** Trung vị 1192 so với 1183 rps nằm trong dải dao động giữa các lần chạy. Thay đổi vẫn giữ lại vì đơn giản và không có hại, nhưng không được tính là cải tiến hiệu năng.
2. **Chạy 2 worker** (`WEB_CONCURRENCY=2`, cùng 2 CPU). Kết quả: throughput trung vị **+53%** (1183 → 1814 rps), p50 **−39%** (39,9 → 24,5 ms), p95 **−17%** (55,6 → 46,0 ms). Dải min–max của hai cấu hình không chồng nhau với throughput và p50; với p95 thì có chồng nhau, nên mức giảm p95 chưa chắc chắn. Bộ nhớ tăng từ khoảng 45 MiB lên khoảng 115 MiB.

## 4. Giới hạn của phép đo

- Client chạy cùng máy với server, nên mức khoảng 2k rps có thể là giới hạn của client chứ không phải của server; mức tăng thật khi tách máy có thể khác.
- Closed loop che bớt độ trễ khi server chậm (hiện tượng *coordinated omission*): server chậm thì client tự gửi ít đi. Phép so sánh chỉ hợp lệ giữa các cấu hình chạy cùng mức đồng thời. Chưa có lần chạy open-loop (tốc độ cố định).
- p99 không cải thiện (khoảng 62–66 ms), có thể do lịch CPU của VM.
- Chỉ đo endpoint analyze; generate có chi phí tương tự với mock (lần đo sơ bộ: khoảng 900 rps ở c=10, 1 CPU).

## 5. Ý nghĩa khi chạy với Gemini thật

- Độ trễ live (30/11, OpenRouter `google/gemini-3.8-flash`, một request mỗi lần, chưa đo tải song song): analyze có kiểm duyệt gợi ý p50 khoảng 10 s, p95 khoảng 30 s, chậm nhất 46 s, 11/81 lời gọi vượt deadline cũ 25 s (1/81 vượt deadline mới 45 s); sinh đề p50 146 s, p95 250 s, vượt deadline cũ 90 s, dưới deadline mới 300 s. Nguồn: `services/ai-service/evaluation/results/README.md`.
- Với model thật, mỗi request chờ model nhiều giây; một worker async vẫn phục vụ nhiều request đang chờ cùng lúc, nên số worker không phải nút thắt. Nút thắt sẽ là **quota và độ trễ của Gemini**.
- Biện pháp đúng chỗ: `ai_cache` ở Gateway (cùng `problem_id` và `source_code_sha256` thì không gọi lại model), rate limit theo người dùng ở Gateway, `GEMINI_THINKING_LEVEL=LOW` để giảm độ trễ, và deadline đã có.
- Deadline đã chốt: analyze 45 s, generate 300 s; timeout Gateway 60 s và 320 s (#45).
- Việc còn lại: đo tải song song với model thật trong giới hạn chi phí.

## 6. Cách chạy lại

```bash
cd services/ai-service
docker build -t algobloom-ai-service .
docker run -d --name ai-perf -p 8001:8001 -e INTERNAL_API_KEY=perf-key -e WEB_CONCURRENCY=2 --cpus 2 --memory 1g algobloom-ai-service
INTERNAL_API_KEY=perf-key uv run python loadtest/run.py --endpoint analyze -c 50 -d 15 --warmup 5 \
  --server-workers 2 --server-cpus 2 --note "..." --out result.json
```
