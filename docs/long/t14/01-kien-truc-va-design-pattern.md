# Kiến trúc và design pattern — AI Pedagogical Service

Ngày: 30/11/2026. Phạm vi: `services/ai-service` (phần của Long). Mỗi pattern ghi lý do kỹ thuật và chỗ nó nằm trong code, để trả lời khi giảng viên chỉ định một endpoint.

## 1. Tổ chức module

```
routes/      HTTP: đọc body có giới hạn, validate request, gọi agent      (app/routes/ai.py)
security     X-Internal-API-Key, X-Request-ID, access log                 (app/security.py)
agents/      prompt, gọi model qua retry, validate output, guard           (app/agents/)
llm_client/  interface LLMClient, retry, MockLLMClient, GeminiClient       (app/llm_client/)
schemas      nạp schemas/*.json, lỗi theo field, luật nghiệp vụ tier       (app/schemas.py)
errors       AIErrorResponse, mã lỗi → HTTP status, retryable              (app/errors.py)
config       biến môi trường, kiểm tra khi khởi động                       (app/config.py)
```

Phụ thuộc đi một chiều `routes → agents → llm_client`. `routes` không biết provider; `llm_client` không biết HTTP của service. Không có database: trạng thái job, cache và người dùng thuộc Gateway.

## 2. Pattern đã triển khai

| Pattern | Ở đâu | Lý do kỹ thuật |
|---|---|---|
| **Adapter / Strategy** cho provider | `LLMClient` (`llm_client/base.py`), hai cài đặt `MockLLMClient` và `GeminiClient`; chọn ở `main._default_llm` theo `MOCK_AI` | Đổi provider hoặc chạy offline mà không sửa agent và route; test thay client bằng fake |
| **Retry với exponential backoff + full jitter, trong một deadline** | `llm_client/retry.py` | Free Tier hay trả 429. Jitter tránh nhiều request retry cùng lúc; deadline giữ `/analyze` (đồng bộ) dưới 45 s; tôn trọng `Retry-After` |
| **Validate output không tin cậy** (lớp chống "ô nhiễm" dữ liệu, *anti-corruption layer*) | `agents/base.check`, `schemas.py`, `agents/guards.py` | Output của LLM là dữ liệu không tin cậy. Mọi response đi qua JSON Schema, luật tier và bộ lọc gợi ý trước khi tới Gateway; sai thì `502` thay vì dữ liệu hỏng |
| **Schema là nguồn sự thật + contract test** | `schemas/*.json` dùng cho cả validate runtime và `openapi.yaml`; `tests/test_contract.py` | Code, spec và mock không lệch nhau; Gateway tích hợp sớm với Prism hoặc `MOCK_AI` cho cùng dữ liệu |
| **Internal service sau API Gateway** (phía AI đã làm; Gateway chưa gọi) | AI service chỉ nhận request có key nội bộ, không publish cổng ra ngoài | Tách AI (chậm, tốn quota) khỏi API public; Gateway lo auth người dùng, cache, job 202 + polling |
| **App factory + dependency injection** | `create_app(settings, llm, policy)` | Test chạy app thật với client giả, đồng hồ giả, cấu hình riêng; không cần mạng |
| **Fail fast khi cấu hình sai** | `config.Settings` (pydantic) | Thiếu key, base URL không https, model ID lạ → container không lên, lỗi rõ ràng và không in secret |

Ở cấp nhóm, pattern chính là **async job (202 Accepted + polling)** cho sinh đề (thiết kế; phần Gateway chưa triển khai tại thời điểm viết): Gateway nhận request, tạo job, gọi AI service rồi đẩy sang judge kiểm chứng. AI service chỉ là một bước đồng bộ trong job đó.

## 3. Trade-off

- **Không hỏi lại model khi output sai (phạm vi MVP):** tiết kiệm quota và giữ thời gian dự đoán được; đổi lại một số request trả `502`. Vòng tự sửa thuộc phần mở rộng sau MVP (issue #16).
- **`/analyze` đồng bộ:** đơn giản cho frontend; đổi lại phải giữ deadline 45 s và Gateway cần timeout lớn hơn (60 s).
- **Bộ lọc gợi ý bằng regex:** tất định, nhanh, test được; đổi lại có thể chặn nhầm hoặc bỏ sót. Prompt vẫn là lớp kiểm soát chính.
- **REST thay vì SDK Gemini:** ít phụ thuộc, kiểm soát được header, timeout, proxy và lỗi; đổi lại phải tự theo dõi thay đổi API.

## 4. Thay đổi so với thiết kế T12

| Thiết kế T12 | Hiện tại | Lý do |
|---|---|---|
| Retry 429/503 | Retry 429, 500/502/503/504 và lỗi kết nối | Tài liệu Gemini khuyến nghị retry 5xx |
| Chưa giới hạn kích thước | `413 PAYLOAD_TOO_LARGE`, `maxLength` ở request và response | Security review |
| `UNSATISFIABLE_REQUEST` chỉ có trong spec | Model có thể từ chối bằng `{"unsatisfiable": {...}}` | Không âm thầm đổi yêu cầu của giáo viên |
| Gợi ý không lộ lời giải chỉ nằm trong prompt | Thêm bộ lọc tất định | Có bằng chứng kiểm thử được |
| 1 process | `WEB_CONCURRENCY` worker | Đo được giới hạn CPU của 1 process (xem `t15/04-performance.md`) |
