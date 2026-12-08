# Kịch bản demo phần AI — T14

Ngày: 01/12/2026. Thời lượng khoảng 4 phút trong demo nhóm. Chạy với `MOCK_AI=true` và nói rõ là mock; nếu có mạng thì chạy thêm một request live (OpenRouter, bài mẫu trong `evaluation/`) ở bước 1. Request live có thể mất 10–30 s.

## Chuẩn bị (trước buổi học)

```bash
cd services/ai-service
uv sync && uv run pytest -q          # kỳ vọng: 544 passed (543 passed, 1 skipped nếu không có Docker)
docker build -t algobloom-ai-service .
docker run -d --name ai-demo -p 8001:8001 -e INTERNAL_API_KEY=change-me algobloom-ai-service
curl -s localhost:8001/health        # {"status":"ok",...,"mock_ai":true}
```

## Các bước

| # | Nói | Làm | Kỳ vọng |
|---|---|---|---|
| 1 | Use case: học sinh bị TLE ở tier 3, xin gợi ý | `curl` analyze với `../../docs/long/t12/examples/analyze-complexity.request.json` và key đúng | `200`, `detected_complexity: O(N^2)`, gợi ý không có code |
| 2 | Lỗi xác thực: AI service chỉ nhận request của Gateway | Gọi lại không có `X-Internal-API-Key` | `401 UNAUTHORIZED`, model không được gọi |
| 3 | Lỗi đầu vào: hợp đồng bằng JSON Schema | Gửi `{"tags":[],"difficulty":5000,...}` tới generate | `422` với `details` theo từng field |
| 4 | Pattern đã triển khai: Adapter cho provider và Retry có backoff + jitter | Mở `app/llm_client/base.py` (interface), `retry.py`; chạy `uv run pytest -q tests/test_retry.py` | 19 passed; chỉ vào test `test_max_retries_counts_retries_after_first_call` (4 lần gọi, chờ 1 s, 2 s, 4 s) |
| 5 | Output của LLM không được tin: schema và bộ lọc gợi ý | `uv run pytest -q tests/test_guards.py tests/test_contract.py` | 95 passed; giải thích một ca chặn ("use binary search") và một ca không chặn ("O(N log N)") |
| 6 | (Nếu giảng viên chọn endpoint) | Mở `openapi.yaml` ở endpoint đó, gọi bằng `curl` | Response khớp schema; contract test đảm bảo điều này |

Lệnh và response mẫu cho bước 1–3 có trong `docs/long/t15/05-api-product-va-quickstart.md` mục 3.3 (chạy từ `services/ai-service`).

## Phương án dự phòng

- Docker lỗi: `INTERNAL_API_KEY=change-me MOCK_AI=true uv run uvicorn app.main:app --port 8001`.
- Mất mạng: không ảnh hưởng (mock không ra mạng; test chạy offline).
- Máy demo hỏng: dùng Prism mock từ `openapi.yaml` hoặc ảnh chụp kết quả các bước đã chuẩn bị trước.

## Câu hỏi có thể gặp

- *Vì sao không retry khi output sai?* Tiết kiệm quota và giữ thời gian trong deadline; vòng tự sửa thuộc phần sau MVP.
- *Nếu Gemini hết quota thì sao?* AI service trả `503` kèm `Retry-After`; Gateway nên trả `429` cho học sinh (đề xuất; Gateway chưa tích hợp). Có thể chuyển provider bằng `LLM_PROVIDER=openrouter` (trả phí, cùng model Gemini) mà không đổi code; khi demo không có mạng thì dùng `MOCK_AI=true`.
- *Có bằng chứng chạy model thật không?* Có: `services/ai-service/evaluation/results/README.md` liệt kê các lần chạy live và điều mỗi lần chứng minh.
- *Làm sao biết code khớp tài liệu?* `tests/test_contract.py` chạy response thật của từng status qua schema trong `openapi.yaml`.
