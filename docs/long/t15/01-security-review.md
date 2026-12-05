# Security review — AI Pedagogical Service (`services/ai-service`)

Ngày: 30/11/2026. Phạm vi: phần của Long (AI service nội bộ). Auth public, RBAC, rate limit theo người dùng và dữ liệu người dùng thuộc Gateway (Khánh). Mỗi mục ghi bằng chứng là test hoặc file trong repo; mục chưa có bằng chứng ghi rõ "chưa kiểm chứng".

## 1. Bề mặt tấn công

| Thành phần | Ai gọi | Bảo vệ |
|---|---|---|
| `POST /internal/ai/*` | Chỉ Gateway, qua mạng Docker nội bộ (`ai_net` trong compose của PR #33, chưa merge) | `X-Internal-API-Key`, giới hạn kích thước, JSON Schema |
| `GET /health` | Docker healthcheck | Không cần key; chỉ trả `status`, `service`, `mock_ai` |
| Gemini `generateContent` | AI service gọi ra ngoài khi `MOCK_AI=false` | Key trong header, https, không proxy từ env, không redirect |

AI service không lưu trạng thái, không truy cập PostgreSQL và không biết người dùng là ai, nên không có dữ liệu chéo người dùng để lộ ở tầng này.

## 2. Xác thực và phân quyền

- Mọi đường dẫn trừ `/health` yêu cầu `X-Internal-API-Key`; so sánh bằng `hmac.compare_digest` (không lộ qua thời gian). Thiếu, rỗng hoặc sai key → `401` **trước khi đọc body**, model không được gọi. Bằng chứng: `tests/test_health_and_auth.py::test_missing_or_wrong_key_is_401`, `test_401_happens_before_body_validation`; `tests/test_validation.py::test_413_requires_auth_first`.
- Key nội bộ là xác thực service-to-service, **không thay RBAC public**. Phân quyền TEACHER/STUDENT và kiểm tra "học sinh chỉ phân tích bài của mình" nằm ở Gateway.
- Docs tự sinh của FastAPI (`/docs`, `/openapi.json`) bị tắt; hợp đồng là `openapi.yaml`.

## 3. Kiểm tra đầu vào

| Lớp | Giới hạn | Bằng chứng |
|---|---|---|
| Body thô | `MAX_BODY_BYTES` = 512 KiB, kiểm tra cả `Content-Length` và khi stream (chunked) → `413` | `tests/test_validation.py::test_body_over_cap_is_413_before_parsing`, `test_chunked_body_over_cap_is_413` |
| JSON Schema request | `source_code` ≤ 65536 ký tự, title ≤ 200, ≤ 4 tier, tag ≤ 64 ký tự, ≤ 20 weak tag; sai → `422` kèm `field` | `tests/test_validation.py` |
| JSON Schema response | Giới hạn độ dài mọi trường văn bản của model (hint ≤ 600, summary ≤ 800, tối đa 10 `sample_cases` mỗi trường ≤ 2000, `slug` theo pattern, code ≤ 8000/16000) → `502` | `tests/test_model_output.py::test_oversized_*` |

## 4. Thông tin nhạy cảm

- `INTERNAL_API_KEY`, `GEMINI_API_KEY` là `SecretStr`; lỗi cấu hình không in giá trị (`hide_input_in_errors`). Bằng chứng: `tests/test_config.py::test_config_errors_do_not_echo_secrets`, `tests/test_health_and_auth.py::test_settings_repr_hides_secrets`.
- Access log chỉ ghi method, path, status, thời gian, `request_id`; không ghi header hay body. Bằng chứng: `test_api_key_never_logged`.
- Gemini key chỉ nằm trong header `x-goog-api-key`, không bao giờ trong URL; client bỏ proxy/.netrc từ môi trường, không theo redirect, `GEMINI_BASE_URL` bắt buộc https (http chỉ cho localhost); `GEMINI_MODEL` chỉ nhận ký tự của model ID vì nó nằm trong đường dẫn. Tài liệu Gemini ghi header này cho Interactions API; đã xác nhận hoạt động với generateContent khi gọi live (30/11). Bằng chứng: `tests/test_gemini_client.py::test_request_shape_key_in_header_not_url`, `test_client_transport_settings`, `tests/test_config.py::test_base_url_must_be_https`, `test_model_id_is_restricted`.
- Lỗi từ provider trả cho Gateway chỉ có status; thông điệp provider chỉ vào log (cắt 200 ký tự). Lý do bị chặn/dừng sớm chỉ nhận tên enum (`[A-Z_]`), còn lại thành `OTHER`.
- Docker image chạy user không phải root (uid 10001); `.env` bị loại khỏi image và Git.
- **Điều khoản dữ liệu Gemini (đọc ngày 30/11/2026, bản hiệu lực 23/03/2026):** với Free Tier, Google *"uses the content you submit to the Services and any generated responses to provide, improve, and develop Google products and services and machine learning technologies"*, người đánh giá có thể đọc input/output, và điều khoản yêu cầu *"Do not submit sensitive, confidential, or personal information to the Unpaid Services"*. Bản trả phí không dùng nội dung để cải thiện sản phẩm. Người dùng API phải từ 18 tuổi. Kết luận: **không gửi code thật của học sinh qua Free Tier**; dùng bản trả phí, hoặc chỉ demo bằng bài mẫu do nhóm tự viết; tài khoản API do nhóm (người trưởng thành) quản lý, học sinh không tự gọi API.

## 5. Prompt injection và nội dung do model sinh ra

- Code học sinh và yêu cầu giáo viên được phân tách bằng dòng `BEGIN/END` mang id ngẫu nhiên 16 hex cho từng request; bài nộp không đoán được id nên không đóng khối dữ liệu sớm được. Bằng chứng: `tests/test_validation.py::test_prompt_fence_cannot_be_closed_by_submission`.
- Mọi output của model đi qua JSON Schema; gợi ý chứa code hoặc nêu tên kỹ thuật bị bộ lọc gợi ý chặn (`app/agents/guards.py`, `tests/test_guards.py`). Regex có giới hạn lặp, chạy tuyến tính trên chuỗi dài (`test_guard_stays_linear_on_adversarial_input`).
- Từ chối của model (`UNSATISFIABLE_REQUEST`) chỉ nhận field trong danh sách cho phép; `reason` ≤ 300 ký tự, gộp thành một dòng không ký tự điều khiển.
- **Rủi ro còn lại:** đã có phân tách và bộ lọc nhưng chưa thử với model thật; học sinh có thể viết comment trong code để kéo model vào câu trả lời bị chặn (502 lặp lại). Tác hại chủ yếu với chính phản hồi của học sinh đó; Gateway không nên tự retry `INVALID_MODEL_OUTPUT` của analyze và không tính các 502 này vào circuit breaker.

## 6. Rate limiting, retry và DoS

- AI service không có rate limit theo người dùng (không biết người dùng); việc này và cache `ai_cache` thuộc Gateway.
- Gọi provider có retry giới hạn: `MAX_RETRIES=3` (tối đa 4 lần gọi), backoff có jitter, tôn trọng `Retry-After`, không bắt đầu lượt chờ vượt deadline (45 s analyze, 300 s generate). Hết lượt → `503` kèm `Retry-After` để Gateway lùi lại. Bằng chứng: `tests/test_retry.py`.
- Kết nối tới provider có connect timeout 5 s để kết nối treo được retry thay vì ăn hết deadline.
- Với `WEB_CONCURRENCY=N`, mỗi worker retry độc lập; tổng số lần gọi provider có thể gấp N lần khi quota cạn.

## 7. Rủi ro và khuyến nghị

| # | Rủi ro | Mức | Trạng thái / khuyến nghị | Ai |
|---|---|---|---|---|
| S1 | Code học sinh gửi sang Google bị dùng để cải thiện sản phẩm (Free Tier, đã xác nhận trong điều khoản) | Cao nếu dùng dữ liệu thật | Free Tier chỉ dùng với bài mẫu do nhóm viết; bản trả phí cho dữ liệu thật; ghi rõ trong báo cáo cuối kỳ | Long |
| S2 | Prompt injection làm lộ lời giải | Trung bình | Đã có rào và bộ lọc; còn thiếu thử với model thật | Long |
| S3 | Key nội bộ lộ → gọi AI tốn quota | Trung bình | Không publish cổng 8001; đổi key định kỳ (runbook); Gateway giữ key trong secret | Long, Nam |
| S7 | Kiểm thử truy cập chéo người dùng | — | Không áp dụng ở AI service (không có dữ liệu người dùng). Kiểm thử 401/403 và truy cập chéo thuộc test của Gateway (#5, #7); phía AI chỉ có test thiếu/sai key nội bộ | Khánh |
| S4 | Học sinh spam analyze | Trung bình | Rate limit theo người dùng và `ai_cache` ở Gateway | Khánh |
| S5 | `error.details` chứa một đoạn input | Thấp | Gateway không trả nguyên `details` ra API public | Khánh |
| S6 | Nhiều worker nhân áp lực quota | Thấp | Đặt `WEB_CONCURRENCY` theo số CPU; giảm `MAX_RETRIES` nếu quota nhỏ | Long |
