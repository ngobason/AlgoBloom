# Test report — AI Pedagogical Service

Ngày: 01/12/2026, chạy lại 06/12 tại `0c146e6`. Nhánh `feat/w14-long-ai-quality` (PR #48). Lệnh: `cd services/ai-service && uv run pytest -q --cov`.

## 1. Kết quả

**544 passed, 0 failed, 0 skipped** (khoảng 30 s, không gọi mạng): 350 test của service và 194 test của bộ đánh giá (`evaluation/`). `test_fixture_programs.py` và các test đánh giá cần trình biên dịch C++; một test sandbox cần Docker (tự bỏ qua nếu không có). Coverage của `app/`: **98%** (803 statement, 168 branch).

| File test | Số test | Kiểm tra |
|---|---|---|
| `test_health_and_auth.py` | 13 | `/health` không cần key; thiếu, rỗng hoặc sai key → 401 trước khi đọc body; `X-Request-ID`; key không vào log |
| `test_validation.py` | 28 | JSON hỏng, body không phải object, vi phạm schema theo field, giới hạn kích thước, 413 (kể cả chunked), JSON lồng quá sâu, Unicode lỗi, phân tách prompt chống injection |
| `test_mock_endpoints.py` | 5 | `MOCK_AI=true` đúng schema, tất định, không mở kết nối mạng, trùng example trong spec |
| `test_model_output.py` | 36 | Output sai (không phải JSON, lồng quá sâu, Unicode lỗi, thiếu field, sai luật tier, generator không đọc `sys.argv`, quá dài) → 502; lỗi bất ngờ → 500 có một dòng access log; model không ghi đè `model_version`/`target_complexity`; từ chối → 422 |
| `test_guards.py` | 54 | Gợi ý lộ code hoặc tên kỹ thuật bị chặn; câu Big-O hợp lệ không bị chặn nhầm; chạy tuyến tính trên chuỗi dài |
| `test_retry.py` | 19 | Backoff tăng gấp đôi, jitter, `Retry-After`, `MAX_RETRIES=3` là 4 lần gọi, 5xx tạm thời được retry, 4xx dừng ngay, deadline, 504 |
| `test_gemini_client.py` | 44 | Hình dạng request (key trong header, không trong URL), parse response, map lỗi 429/5xx/kết nối/bị chặn, response dị dạng → 502, đầu-cuối qua app |
| `test_openrouter_client.py` | 48 | Provider thứ hai: key trong header, `response_format` theo schema, `data_collection: deny`, lỗi trả kèm HTTP 200, map 402/408/429/5xx, model ID bị giới hạn (không router, không `:variant`) |
| `test_hint_review.py` | 30 | Lần gọi thứ hai kiểm duyệt gợi ý: viết lại tối đa một lần, lộ hai lần → 502, lỗi kiểm duyệt → chặn (fail closed), dùng chung deadline, reviewer không thấy code, chặn feedback nhắm vào reviewer, `detected_complexity` chỉ là Big-O |
| `test_config.py` | 24 | Mặc định khớp `.env.example`, mọi key trong `.env.example` là setting thật, base URL https, model ID, preflight khi cấu hình sai |
| `test_fixture_programs.py` | 8 | Chạy thật generator của fixture với N = 10²..10⁵ (đúng định dạng, tất định theo seed); biên dịch lời giải C++ và so với sample |
| `test_contract.py` | 41 | Route khớp `openapi.yaml`; enum mã lỗi khớp; response thật của từng status (200/401/413/422/500/502/503/504) khớp schema trong spec; mọi example hợp lệ |
| `test_eval_bigo.py` | 86 | So khớp Big-O: các cách viết tương đương được chấp nhận, các bound khác nhau không bị coi là một, cận dưới Ω không được tính |
| `test_eval_dataset.py` | 74 | Bộ chạy chương trình (TLE, RE, bộ nhớ, dọn tiến trình con); 27 request đánh giá khớp hợp đồng, khớp lời giải và có nguồn gốc (hash, giới hạn) |
| `test_eval_run.py` | 34 | Chấm điểm (baseline, McNemar, Wilson, kappa), kiểm tra đề sinh ra theo giới hạn của giáo viên, sandbox Docker chặn output quá lớn, mạng và giấu bộ nhớ |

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
| Gợi ý của model thật mô tả luôn cách giải (5/17 gợi ý bị gắn cờ lộ, 30/11) | Bộ đánh giá chạy live | Prompt chặt hơn và lần gọi kiểm duyệt gợi ý (`187bf67`, `36ba313`); chạy lại: 0/17 bị gắn cờ |
| Script verify của compose (PR #33) xoá volume dev và không bắt lỗi spec 403 | Chạy thử PR của Nam | Đã comment trên PR #33 (phần của Nam) |

## 3. Chưa kiểm thử

- **Model thật (đã gọi live 30/11–01/12):** kết quả ở `services/ai-service/evaluation/results/` (xem `README.md` trong đó). Header `x-goog-api-key`, `responseJsonSchema` có `anyOf` ở gốc và prompt injection (3 ca) đã kiểm tra. `gemini-3.8-flash` trên Gemini Free Tier trả 403/429/503 nên các lần chạy 3.8 đi qua OpenRouter. Còn thiếu: hai người chấm `hint-review.csv`. Với 27 ca, 27/27 đúng chỉ cho cận dưới khoảng 87,5% (Wilson 95%); muốn chứng minh tỉ lệ đúng khoảng 99% cần khoảng 300 ca.
- **Tích hợp Gateway → AI → Judge:** Gateway trên `main` đã gọi AI (#41); chưa có transcript E2E với DB và Judge thật (chờ #47, #45).
- **Hiệu năng live:** mới có độ trễ từ bộ đánh giá (một request mỗi lần, không tải song song). Analyze có kiểm duyệt: p50 khoảng 10 s, p95 khoảng 30 s, chậm nhất 46 s, vượt deadline cũ 25 s ở 11/81 lời gọi. Generate: p50 146 s, p95 250 s, vượt deadline cũ 90 s. Deadline mới: analyze 45 s (1/81 lời gọi vượt), generate 300 s (không lời gọi nào vượt); timeout Gateway 60 s và 320 s (#45).
- `404`/`405` (đường dẫn hoặc method không tồn tại) vẫn trả body mặc định của FastAPI (`{"detail": ...}`), không theo envelope lỗi; Gateway chỉ gọi hai endpoint trong hợp đồng nên chưa xử lý.
- Phần chưa phủ trong `app/` (coverage 98%): nhánh client ngắt kết nối giữa lúc gửi body, nhánh dựng app từ biến môi trường khi khởi động uvicorn, nhánh retry khi deadline đã hết sẵn, nhánh lỗi nạp schema của `preflight`, và vòng sinh lại id phân tách (chỉ chạy khi id trùng nội dung, gần như không xảy ra).
