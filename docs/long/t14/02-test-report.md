# Test report — AI Pedagogical Service

Ngày: 30/11/2026. Nhánh `feat/w14-long-ai-quality` (chưa push). Lệnh: `cd services/ai-service && uv run pytest -q --cov`.

## 1. Kết quả

**465 passed, 0 failed, 0 skipped** (khoảng 40 s, không gọi mạng): 272 test của service và 193 test của bộ đánh giá (`evaluation/`). `test_fixture_programs.py` và các test đánh giá cần trình biên dịch C++; một test sandbox cần Docker (tự bỏ qua nếu không có). Coverage của `app/`: **98%** (644 statement, 118 branch).

| File test | Số test | Kiểm tra |
|---|---|---|
| `test_health_and_auth.py` | 13 | `/health` không cần key; thiếu, rỗng hoặc sai key → 401 trước khi đọc body; `X-Request-ID`; key không vào log |
| `test_validation.py` | 28 | JSON hỏng, body không phải object, vi phạm schema theo field, giới hạn kích thước, 413 (kể cả chunked), JSON lồng quá sâu, Unicode lỗi, phân tách prompt chống injection |
| `test_mock_endpoints.py` | 5 | `MOCK_AI=true` đúng schema, tất định, không mở kết nối mạng, trùng example trong spec |
| `test_model_output.py` | 36 | Output sai (không phải JSON, lồng quá sâu, Unicode lỗi, thiếu field, sai luật tier, generator không đọc `sys.argv`, quá dài) → 502; lỗi bất ngờ → 500 có một dòng access log; model không ghi đè `model_version`/`target_complexity`; từ chối → 422 |
| `test_guards.py` | 54 | Gợi ý lộ code hoặc tên kỹ thuật bị chặn; câu Big-O hợp lệ không bị chặn nhầm; chạy tuyến tính trên chuỗi dài |
| `test_retry.py` | 19 | Backoff tăng gấp đôi, jitter, `Retry-After`, `MAX_RETRIES=3` là 4 lần gọi, 5xx tạm thời được retry, 4xx dừng ngay, deadline, 504 |
| `test_gemini_client.py` | 44 | Hình dạng request (key trong header, không trong URL), parse response, map lỗi 429/5xx/kết nối/bị chặn, response dị dạng → 502, đầu-cuối qua app |
| `test_config.py` | 24 | Mặc định khớp `.env.example`, mọi key trong `.env.example` là setting thật, base URL https, model ID, preflight khi cấu hình sai |
| `test_fixture_programs.py` | 8 | Chạy thật generator của fixture với N = 10²..10⁵ (đúng định dạng, tất định theo seed); biên dịch lời giải C++ và so với sample |
| `test_contract.py` | 41 | Route khớp `openapi.yaml`; enum mã lỗi khớp; response thật của từng status (200/401/413/422/500/502/503/504) khớp schema trong spec; mọi example hợp lệ |
| `test_eval_bigo.py` | 86 | So khớp Big-O: các cách viết tương đương được chấp nhận, các bound khác nhau không bị coi là một, cận dưới Ω không được tính |
| `test_eval_dataset.py` | 74 | Bộ chạy chương trình (TLE, RE, bộ nhớ, dọn tiến trình con); 27 request đánh giá khớp hợp đồng, khớp lời giải và có nguồn gốc (hash, giới hạn) |
| `test_eval_run.py` | 33 | Chấm điểm (baseline, McNemar, Wilson, kappa), kiểm tra đề sinh ra theo giới hạn của giáo viên, sandbox Docker chặn output quá lớn, mạng và giấu bộ nhớ |

Ngoài pytest:
- `docker build` và `docker run` tại commit `92dec7a`: image 323 MB, healthcheck `healthy`, uid 10001, 401/200/200/422, key không có trong log; cấu hình sai với 2 worker → exit 3, không lộ secret.
- Load test: xem [`../t15/04-performance.md`](../t15/04-performance.md).
- Contract test được thử ngược (thủ công, ngày 30/11): xoá `413` khỏi spec thì 5 test fail.

## 2. Lỗi tìm ra và đã sửa

| Lỗi | Phát hiện bởi | Sửa ở |
|---|---|---|
| File trên ổ ExFAT có quyền 700, user non-root trong image không đọc được code | `docker run` | `COPY --chown` (`306bdb8`) |
| Lỗi cấu hình của pydantic in nguyên biến môi trường, kể cả key | `docker run` với cấu hình sai | `hide_input_in_errors` (`8174645`) |
| uvicorn dựng app hai lần | Log khởi động | Cache app (`644acb9`) |
| Kết nối treo ăn hết deadline mà không retry | Review | Connect timeout 5 s |
| Base URL rỗng hoặc thiếu scheme bị coi là lỗi mạng tạm thời (503) | Review | Kiểm tra trong `Settings`, lỗi giao thức không retry |
| Response dị dạng của provider → 500 thay vì 502 | Review | Parse chặt trong `extract_text` |
| Code học sinh có thể đóng thẻ `</student_submission>` để chèn lệnh | Review | Phân tách dữ liệu bằng dòng BEGIN/END mang id ngẫu nhiên mỗi request |
| Bộ lọc gợi ý chặn nhầm "C++", "for (almost)…", câu Big-O; bỏ sót số nhiều, gạch nối, tiếng Việt | Review | Viết lại pattern, thêm test |
| Một regex của bộ lọc chạy theo bình phương độ dài chuỗi | Review (đo thời gian) | Giới hạn lặp, chạy sau khi schema đã cắt độ dài |
| Nhiều worker + cấu hình sai → uvicorn khởi động lại worker mãi | Review trên Docker | `app.preflight`, exit code 3 |
| JSON lồng quá sâu và chuỗi có surrogate đơn lẻ → 500 | Review cuối toàn nhánh | Trả 422 (request) hoặc 502 (output model) (`92dec7a`) |
| Lỗi 500 không có dòng access log, traceback bị log hai lần | Review cuối toàn nhánh | Bắt lỗi trong middleware (`92dec7a`) |
| Hết slot trong pool kết nối bị báo nhầm là provider lỗi | Review cuối toàn nhánh | Chờ slot trong deadline (`92dec7a`) |
| Script verify của compose (PR #33) xoá volume dev và không bắt lỗi spec 403 | Chạy thử PR của Nam | Đã comment trên PR #33 (phần của Nam) |

## 3. Chưa kiểm thử

- **Gemini thật:** chưa có key. Client đã test với transport giả lập. Cần một lần gọi live để xác nhận header `x-goog-api-key` với generateContent, `anyOf` ở gốc `responseJsonSchema`, chất lượng gợi ý và prompt injection với model thật.
- **Tích hợp Gateway → AI → Judge:** Gateway chưa gọi AI service; chưa có transcript với DB thật.
- **Hiệu năng live:** chỉ có số đo mock.
- `404`/`405` (đường dẫn hoặc method không tồn tại) vẫn trả body mặc định của FastAPI (`{"detail": ...}`), không theo envelope lỗi; Gateway chỉ gọi hai endpoint trong hợp đồng nên chưa xử lý.
- Phần chưa phủ trong `app/` (coverage 98%): nhánh client ngắt kết nối giữa lúc gửi body, nhánh dựng app từ biến môi trường khi khởi động uvicorn, nhánh retry khi deadline đã hết sẵn, nhánh lỗi nạp schema của `preflight`, và vòng sinh lại id phân tách (chỉ chạy khi id trùng nội dung, gần như không xảy ra).
