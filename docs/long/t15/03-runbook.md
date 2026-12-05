# Runbook — AI Pedagogical Service

Ngày: 30/11/2026. Dùng khi demo hoặc vận hành `services/ai-service`. Mỗi lỗi có dấu hiệu, cách kiểm tra và cách xử lý.

## Kiểm tra nhanh

```bash
curl -s http://ai-service:8001/health          # {"status":"ok","service":"algobloom-ai-service","mock_ai":...}
docker inspect -f '{{.State.Health.Status}}' <container>   # algobloom-ai-service trong compose của PR #33
docker logs --since 10m <container> | grep -E ' -> (4|5)[0-9][0-9] |provider'
```

Mỗi dòng access log có `request_id`. Gateway gửi `X-Request-ID` thì có thể đối chiếu log hai bên theo id đó.

## Sự cố thường gặp

| Dấu hiệu | Nguyên nhân thường gặp | Kiểm tra | Xử lý |
|---|---|---|---|
| Container thoát với exit code 3, log có `ai-service: invalid configuration` | Thiếu `INTERNAL_API_KEY` (`Field required`); `MOCK_AI=false` mà không có `GEMINI_API_KEY` (`Value error`); `GEMINI_BASE_URL` không phải https; `GEMINI_MODEL` có ký tự lạ (`String should match pattern`) | Các dòng ngay dưới `invalid configuration` (không chứa giá trị secret) | Sửa biến môi trường, khởi động lại |
| Mọi request trả `401 UNAUTHORIZED` | Key của Gateway và AI service khác nhau | So `INTERNAL_API_KEY` ở hai service (không in ra log) | Đặt cùng một giá trị, khởi động lại cả hai |
| Nhiều `503 UPSTREAM_RATE_LIMITED` | Hết quota Gemini Free Tier | Log `provider unavailable after N retries status=429` (N < 3 nếu `Retry-After` vượt deadline) | Chờ theo `Retry-After`; giảm tải; chuyển `LLM_PROVIDER=openrouter` (trả phí, cùng model) hoặc khi demo chuyển `MOCK_AI=true` (dữ liệu mock trùng example trong spec) |
| `503 UPSTREAM_UNAVAILABLE` | Gemini lỗi 5xx hoặc mất mạng | Log `status=500/502/503/504/None` | Thử lại sau; nếu kéo dài, chuyển `LLM_PROVIDER=openrouter` hoặc `MOCK_AI=true` |
| `504 UPSTREAM_TIMEOUT` | Model trả lời chậm hơn deadline | Thời gian trong access log gần 45 s (analyze) hoặc 300 s (generate) | Đặt `GEMINI_THINKING_LEVEL=LOW` để giảm độ trễ; kiểm tra timeout HTTP của Gateway lớn hơn deadline |
| `500 INTERNAL_ERROR`, log `provider rejected request status=400/401/403/404` | Gemini key sai hoặc bị thu hồi, sai model ID | Thông điệp provider trong log (đã cắt 200 ký tự) | Kiểm tra key và `GEMINI_MODEL`, đổi key nếu cần |
| `502 INVALID_MODEL_OUTPUT` tăng đột biến | Model đổi hành vi (đổi phiên bản, bị chặn, hết token, gợi ý lộ lời giải) | `details[].field`/`reason` trong response; `model_version` | Ghim `GEMINI_MODEL`; nếu `MAX_TOKENS` thì tăng `GEMINI_MAX_OUTPUT_TOKENS`; nếu do `guards` thì xem lại prompt |
| `413 PAYLOAD_TOO_LARGE` | Gateway gửi body > 512 KiB | Kích thước bài nộp | Gateway nên chặn input học sinh trước; chỉ tăng `MAX_BODY_BYTES` khi có lý do |

## Đổi key

1. Tạo key mới (Gemini: trong AI Studio; key nội bộ: chuỗi ngẫu nhiên ≥ 32 ký tự).
2. Key nội bộ: cập nhật đồng thời cho Gateway và AI service, khởi động lại cả hai. Không có giai đoạn chấp nhận hai key, nên làm lúc ít tải.
3. Gemini key: cập nhật `GEMINI_API_KEY`, khởi động lại AI service, gọi thử mỗi endpoint một lần, rồi thu hồi key cũ.
4. Không dán key vào issue, PR, log hay chat.

## Phương án dự phòng khi demo

- Mất mạng hoặc hết quota: `MOCK_AI=true` cho kết quả tất định, trùng example trong `openapi.yaml`; ghi rõ là mock khi trình bày.
- AI service hỏng hẳn: Gateway có thể trỏ sang Prism mock (`npx @stoplight/prism-cli@5 mock services/ai-service/openapi.yaml -p 4011`).

## Theo dõi sau triển khai

- Tỉ lệ `5xx` theo mã (`502`/`503`/`504`) và theo `model_version`.
- Thời gian phản hồi p95 của mỗi endpoint: access log ghi thời gian từng request (`... -> 200 in 12ms`); tính p95 bằng script hoặc đưa log vào công cụ log tập trung nếu nhóm có.
- Số lần `provider rejected` (thường là lỗi cấu hình).
- Bộ nhớ container: khoảng 45 MiB cho 1 worker, 115 MiB cho 2 worker (đo ngày 30/11/2026 với mock).
