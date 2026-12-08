# Vòng đời hợp đồng AI nội bộ — versioning, tương thích, deprecation

Ngày: 30/11/2026. Phạm vi: hợp đồng `services/ai-service/openapi.yaml` (consumer duy nhất là Gateway) và cấu hình model. API public của nhóm (`contracts/openapi.yaml`) do Khánh quản lý; kịch bản v1 → v2 của API public nằm trong báo cáo nhóm.

## 1. Những gì đang được version

| Đối tượng | Hiện tại | Nơi ghi |
|---|---|---|
| Hợp đồng HTTP nội bộ | `0.2.0-w14` (field `info.version`; `0.1.0-w12` ở T12, tăng minor ở W14 vì thêm `413`, giới hạn kích thước, từ chối `UNSATISFIABLE_REQUEST`) | `services/ai-service/openapi.yaml` |
| Schema request/response | Một bộ duy nhất, là nguồn sự thật | `services/ai-service/schemas/*.schema.json` |
| Model | `GEMINI_MODEL` (mặc định `gemini-3.8-flash`) | biến môi trường; trả về trong `model_version` của mỗi response |
| Prompt | Theo commit | `app/agents/prompts.py` |

`model_version` có trong mọi response nên Gateway có thể lưu kèm `ai_cache` và vô hiệu cache khi model đổi.

## 2. Quy tắc tương thích

Không phá vỡ (tăng minor, Gateway không phải sửa):
- Thêm trường **tuỳ chọn** vào request, hoặc thêm trường vào response (Gateway bỏ qua trường lạ).
- Nới giới hạn (tăng `maxLength`, `maxItems`).
- Đổi model hoặc prompt mà output vẫn đúng schema; giá trị `model_version` đổi theo.

Phá vỡ (tăng major, cần kế hoạch chuyển đổi):
- Xoá hoặc đổi tên trường, đổi kiểu, thêm trường **bắt buộc** vào request.
- Siết giới hạn request (request hợp lệ trước đây giờ bị `422`).
- Đổi ý nghĩa status code.

Trường hợp cần lưu ý: thêm **mã lỗi mới** (như `PAYLOAD_TOO_LARGE` ở W14). Không phá vỡ nếu Gateway xử lý mã lạ theo HTTP status (ghi trong README, mục "Errors, retry and deadlines"). Mỗi mã mới vẫn cần báo Gateway qua comment trước khi merge; với `413` và các giới hạn của W14, việc này **chưa làm** (chờ push).

Contract test (`tests/test_contract.py`) chặn việc code và `openapi.yaml` lệch nhau: route, enum mã lỗi, schema response của từng status và mọi example.

## 3. Kịch bản v1 → v2 (minh hoạ)

**Thay đổi:** `guiding_questions` đổi từ mảng chuỗi sang mảng object `{ "question": string, "level": 1..3 }`, để frontend mở dần từng mức gợi ý. Đây là thay đổi phá vỡ: Gateway đang đọc chuỗi.

Kế hoạch:
1. **Song song:** thêm `POST /internal/ai/v2/analyze-complexity` với schema mới; v1 giữ nguyên. Cả hai dùng chung agent; v1 chuyển object về chuỗi.
2. **Thông báo:** comment trên issue của Gateway kèm diff schema và ngày dự kiến; response v1 thêm header `Deprecation: true` và `Sunset: <ngày>`.
3. **Chuyển đổi:** Gateway chuyển sang v2 sau feature flag; contract test chạy cho cả hai phiên bản.
4. **Gỡ bỏ:** khi log cho thấy không còn request v1 trong một vòng release, xoá v1 và tăng `info.version` lên `2.0.0`.
5. **Rollback:** nếu v2 lỗi, Gateway tắt flag và quay về v1; v1 vẫn chạy trong suốt thời gian song song.

## 4. Thay đổi model (ví dụ thật)

Tài liệu Gemini (đọc ngày 30/11/2026) ghi `gemini-2.5-flash` đã deprecated, từ 01/12/2026 request sẽ tự chuyển sang `gemini-3.5-flash-lite`. Compose trong PR #33 của Nam (chưa merge) đang để mặc định `gemini-2.5-flash`, nên nếu không đổi, model thực sự trả lời sẽ thay đổi mà không ai cấu hình. Cách xử lý:
- Đặt `GEMINI_MODEL` tường minh (`gemini-3.8-flash`, có trong tài liệu là Stable) ở một nơi duy nhất và đồng bộ `.env.example` với compose.
- Chạy lại contract test và bộ kiểm tra output, rồi một lần gọi live cho mỗi endpoint trước khi đổi model ở môi trường demo.
- Gateway vô hiệu `ai_cache` theo `model_version`.

## 5. Quy trình release

1. Nhánh `feat/...` → PR có checklist: `uv run pytest -q`, contract test, `docker build`, cập nhật `openapi.yaml` và README nếu hợp đồng đổi.
2. Review bởi ít nhất một thành viên. Thay đổi hợp đồng phải được Khánh (consumer) xác nhận.
3. Merge vào `main`; gắn tag `ai-service/vX.Y.Z` theo bảng tương thích ở mục 2 (chỉ khi nhóm chốt release).
4. Triển khai: build image, chạy healthcheck, smoke test (`/health`, một request có key cho mỗi endpoint), theo dõi log 502/503 trong 15 phút.
5. Sự cố: xem `03-runbook.md`; rollback bằng image trước.
