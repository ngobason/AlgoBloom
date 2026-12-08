# Thiết kế dịch vụ AI của Long

Ngày: 24/11/2026. Mốc: T12. Trạng thái: đề xuất để xem xét.

## 1. Bài toán và người dùng
Giáo viên cần tạo bài từ kỹ năng và độ khó mục tiêu. Học sinh cần hiểu nguyên nhân mã chạy chậm mà không nhận toàn bộ lời giải. Dịch vụ AI hỗ trợ hai nhu cầu này thông qua Gateway.

Gateway là API consumer trực tiếp của AI Service. Trình duyệt không giữ khóa nội bộ hoặc khóa model. Giáo viên và học sinh sử dụng API công khai do Gateway cung cấp.

## 2. Phạm vi MVP
- Sinh đề, định dạng vào/ra, constraints, ví dụ, generator Python và reference C++.
- Nhận source code và timings để trả phân tích độ phức tạp cùng câu hỏi Socratic.
- Kiểm tra request/response theo bốn JSON Schema hiện có.
- Xác thực nội bộ, timeout, bounded retry và mock xác định.

Chưa đưa agent orchestration, kho tái sử dụng, difficulty calibration, recommendation hay formal proof vào điều kiện T12/P0. Không tuyên bố số đo thời gian tự chứng minh Big-O hoặc bài sinh tự động luôn đúng.

## 3. Quyết định công nghệ đề xuất
Chọn Python FastAPI. JSON Schema trong `services/ai-service/schemas/` là nguồn hợp đồng. Model provider được đặt sau một interface chung với mock provider. Chốt dependency versions ở bước triển khai và kiểm thử T13.

Lựa chọn này thuận tiện cho xử lý JSON, model SDK và logic sinh bài trong thời hạn bốn tuần. Đổi lại, nhóm vận hành thêm một môi trường Python bên cạnh Go. Cần khóa dependencies, Docker và hướng dẫn chạy lại. Không thêm framework đa tác nhân vào MVP.

## 4. Ranh giới dịch vụ
| Thành phần | Trách nhiệm |
|---|---|
| Gateway — Khánh | JWT/RBAC, DB, job state, cache phân tích và điều phối |
| AI Service — Long | Input/schema, model request, output validation, generation/analysis và retry |
| Judge Worker — Nam | Chạy mã trong sandbox, verify/judge và timings |
| Frontend — Sơn | Chọn tags, yêu cầu phân tích, polling và hiển thị |

```mermaid
sequenceDiagram
    participant UI as Frontend
    participant GW as Gateway
    participant AI as AI Service
    participant JW as Judge Worker
    UI->>GW: POST /api/v1/problems/generate
    GW-->>UI: 202 và job_id
    GW->>AI: POST /internal/ai/generate-problem
    AI-->>GW: Candidate đúng schema hoặc lỗi
    GW->>JW: verify_jobs qua Redis
    JW-->>GW: verify_results qua Redis
    UI->>GW: GET /api/v1/jobs/{jobId}
    GW-->>UI: Trạng thái và kết quả nếu có
```

AI Service không ghi PostgreSQL và không nhận vai trò chấm mã. Response đúng schema chỉ là candidate; kết quả sandbox thuộc bước tiếp theo. Human publication gate đầy đủ thuộc P1 #16, chưa được coi là đã có trong P0.

## 5. Hợp đồng nội bộ
| Operation | Input chính | Output chính |
|---|---|---|
| POST `/internal/ai/generate-problem` | tags, difficulty, time_limit_ms, memory_limit_mb; weakness context tùy chọn | slug/title/statement/formats/constraints/complexity, sample_cases, 4 tiers, generator_code, reference_solution_cpp, model_version |
| POST `/internal/ai/analyze-complexity` | problem_title, target_complexity, language, source_code, verdict, subtask_timings | detected_complexity, target_complexity, bottleneck_summary, socratic_hint, guiding_questions, model_version |
| GET `/health` | Không có body | status, service, mock_ai |

Hai POST dùng `Content-Type: application/json` và `X-Internal-API-Key`. Đề xuất chốt: `/health` **không** yêu cầu key, chỉ trả status/service/mock_ai và không lộ cấu hình, để healthcheck Docker không cần giữ secret; chờ Nam (Compose) và Khánh xác nhận. Không đưa key vào URL. Hợp đồng đầy đủ, gồm cả các response lỗi, nằm trong [`services/ai-service/openapi.yaml`](../../../services/ai-service/openapi.yaml).

Giới hạn request theo schema hiện tại: 1–4 tags, difficulty 800–3500, time limit 500–10000 ms và memory 64–1024 MB. Language phân tích: cpp17/cpp20/python3. Guiding questions: 1–4 câu.

## 6. Kiểm tra nghiệp vụ ngoài schema
Schema bốn tiers chưa tự bảo đảm tier/max_n duy nhất và tổng điểm 100. Logic T13 cần kiểm tra thứ tự tiers 1–4, max_n tương ứng 100/1000/10000/100000, tổng điểm và limits nhất quán với request.

Cần kiểm tra ví dụ phù hợp statement/constraints, generator nhận N/seed qua sys.argv và không vượt limits. Việc compile/run phải diễn ra trong sandbox, không chạy mã sinh ra trực tiếp trên máy dịch vụ AI.

Phân tích timings phải xét trường hợp TLE là quan sát bị chặn bởi giới hạn thời gian. Không sử dụng các giá trị TLE như thời gian hoàn thành thật. detected_complexity là chẩn đoán có giới hạn, cần đối chiếu source code và kết quả thực nghiệm.

## 7. Lỗi và retry đề xuất
| Tình huống | Hành vi đề xuất |
|---|---|
| Thiếu/sai internal key | 401, không gọi provider |
| Input không đúng schema | 422, thông tin lỗi đã lọc |
| Provider 429/5xx, lỗi kết nối | Backoff có jitter, số lần và tổng thời gian giới hạn (W14: mở rộng từ 429/503 sang 500/502/504 theo khuyến nghị của provider) |
| Provider timeout | Dừng theo deadline, trả lỗi kiểm soát |
| Model trả JSON/schema sai | Không chuyển response lỗi thành candidate thành công |
| Hết retry | Dừng, báo lỗi rõ ràng để Gateway xử lý job |

Không retry lỗi input/auth. `MAX_RETRIES` là số lần gọi lại **sau** lần đầu (`3` nghĩa là tối đa 4 lần gọi provider). Mỗi request có tổng deadline: `ANALYZE_DEADLINE_MS=25000` vì `/analyze` là lời gọi đồng bộ của API public, và `GENERATE_DEADLINE_MS=90000` vì sinh đề chạy trong job bất đồng bộ (T14 nâng lên 45000 và 300000 theo số đo live). Tôn trọng Retry-After nếu hợp lệ nhưng không vượt tổng deadline. Output sai schema không được hỏi lại model ở P0, để tiết kiệm quota.

Mã lỗi nội bộ đề xuất: `UNAUTHORIZED` (401), `VALIDATION_ERROR` / `UNSATISFIABLE_REQUEST` (422), `INVALID_MODEL_OUTPUT` (502), `UPSTREAM_RATE_LIMITED` / `UPSTREAM_UNAVAILABLE` (503 kèm Retry-After), `UPSTREAM_TIMEOUT` (504) và `INTERNAL_ERROR` (500). Envelope giống `ErrorResponse` public, có thêm `retryable`. Bảng mapping sang job/public error nằm trong [README AI Service](../../../services/ai-service/README.md) và chờ Khánh xác nhận. Phần này không thay đổi error contract public hiện hành.

## 8. Các điểm cần review
1. ~~Chấp nhận FastAPI~~ (đã chốt, PR #23); cách khóa môi trường làm trong #11.
2. Xác nhận `/health` không cần key (đề xuất ở mục 5).
3. Xác nhận error mapping, retry semantics và deadline (đề xuất ở mục 7); request-size limits vẫn còn mở.
4. Model ID/quota thật và chính sách fallback có nhãn.
5. Log correlation: đề xuất header tùy chọn `X-Request-ID` trong hợp đồng nội bộ, không đổi API public.

## 9. Rủi ro đã biết và phương án xử lý
Rút ra từ việc rà soát các tình huống khó trên hợp đồng hiện tại (`contracts/openapi.yaml`, `contracts/redis-schemas.json`, `001_init.sql`). Mục này chỉ là đề xuất; không có mục nào được ghi là đã hiện thực.

| # | Rủi ro | Ảnh hưởng | Phương án đề xuất | Phụ trách | Mốc |
|---|---|---|---|---|---|
| R1 | Reference C++ do AI sinh bị sai (ví dụ tràn `int`) nhưng vẫn chạy kịp thời gian | Judge lấy output của reference làm đáp án, nên học sinh làm đúng lại bị WA | `verify_jobs` hiện không gửi `sample_cases`. Đề xuất thêm trường này để Judge đối chiếu output của reference với ví dụ trong đề (P0); oracle brute force độc lập trên N nhỏ ở P1 (#16/#17) | Long + Nam | T13 (sample), P1 (oracle) |
| R2 | Đề có nhiều đáp án đúng ("in ra một cách bất kỳ") | Judge so khớp chính xác nên đáp án đúng khác cách bị WA | Prompt yêu cầu output duy nhất; bước validate từ chối đề kiểu "bất kỳ". Checker riêng nằm ngoài P0 | Long | T13 |
| R3 | Generator không tái lập theo seed, vượt constraints hoặc quá chậm ở N=10⁵ | Test không ổn định hoặc không hợp lệ | Judge chạy generator 2 lần cùng seed rồi so hash, có time limit riêng cho generator; AI kiểm tra `generator_code` đọc `sys.argv` | Nam + Long | T13 |
| R4 | `/analyze` là lời gọi đồng bộ, còn retry/backoff có thể kéo dài | Vượt timeout của proxy hoặc client | `ANALYZE_DEADLINE_MS` (25000 ở T12, 45000 từ T14), timeout của Gateway lớn hơn deadline này; phương án thay thế là job bất đồng bộ `SUBMISSION_ANALYZE` (đổi hợp đồng public) | Long + Khánh | T13 |
| R5 | Timings không đủ để kết luận: tier nhỏ dưới độ phân giải đo, tier TLE bị cắt ở time limit | Chẩn đoán Big-O sai hoặc quá tự tin | Coi TLE là cận dưới, dựa vào cấu trúc code, nêu giới hạn trong `bottleneck_summary`; có thể thêm trường `confidence` tùy chọn (đổi schema) | Long | T13 |
| R6 | Python đúng thuật toán nhưng TLE vì dùng chung time limit với C++ | AI kết luận nhầm là thuật toán chưa tối ưu | Prompt dùng `language` và xét tỷ lệ tăng thời gian giữa các tier; time limit riêng theo ngôn ngữ cần nhóm quyết | Nhóm | T13 |
| R7 | Prompt injection trong `source_code` hoặc gợi ý lộ lời giải | Lộ lời giải, sai nhiệm vụ | Prompt coi code là dữ liệu; bộ lọc output từ chối hint chứa code block, trả `INVALID_MODEL_OUTPUT` | Long | T13 |
| R8 | Học sinh sửa vài ký tự để né cache và moi dần lời giải; cache không theo phiên bản đề/prompt | Tốn quota, gợi ý cũ sai sau khi đề đổi | Giới hạn số lần phân tích theo (học sinh, bài); khóa `ai_cache` thêm `problem_version` và `prompt_version` | Khánh + Long | T13 |
| R9 | Quota Gemini Free Tier hoặc model ID không khả dụng | Không demo được với provider thật | `MOCK_AI=true` có nhãn, cache, deadline; xác minh `GEMINI_MODEL` thật trong #12 | Long | T13 (#12) |
