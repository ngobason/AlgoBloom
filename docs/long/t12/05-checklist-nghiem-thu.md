# Checklist hoàn tất T12 của Long

Mục tiêu trước mắt: hoàn thành thiết kế và evidence của #3. Các dòng chưa chọn chưa được xác nhận hoàn thành. Cập nhật 29/11/2026: #3 đã đóng ngày 26/11, phần gọi model thật chuyển sang #12.

## 1. Đã chuẩn bị trong bộ tài liệu T12
- [x] Phân định consumer, trách nhiệm SOA và scope P0.
- [x] Soạn đề xuất FastAPI và trade-offs.
- [x] Soạn request examples và prompt cho hai luồng.
- [x] Soạn kịch bản ba operations, phần nói của Long và báo cáo tiến độ.
- [x] Tách kế hoạch khỏi kết quả thực thi; không dùng số liệu giả làm evidence.

## 2. Cần review trước thực thi
- [x] Xác nhận FastAPI: merge trong PR #23 (`db22224`).
- [ ] Quy tắc health: đề xuất `/health` không cần key (mục 5 thiết kế, `services/ai-service/openapi.yaml`); chờ Nam/Khánh xác nhận.
- [ ] Chốt retry/error/timeout boundary với Gateway: đề xuất đã ghi trong `services/ai-service/README.md` và `openapi.yaml`; chờ Khánh xác nhận.
- [ ] Duyệt nội dung hai prompts và input.
- [ ] Chọn model ID và cấu hình khóa cục bộ hợp lệ; không chia sẻ khóa trong chat/tài liệu. (Chuyển sang #12.)

## 3. Evidence còn thiếu
- [ ] Response generation thật + model/config/time + validation output. (Chuyển sang #12.)
- [ ] Response analysis thật + model/config/time + validation output. (Chuyển sang #12.)
- [ ] Nhận xét consistency, tiers, Socratic hint và giới hạn correctness trên response thật (#12). Với mock fixture: ví dụ sinh đề trong `openapi.yaml` nội bộ đã chạy thật (đúng 2 sample, khớp brute force trên 300 test ngẫu nhiên nhỏ, generator tái lập theo seed).
- [ ] Examples OpenAPI đã review với Khánh: ví dụ `/analyze` trong `contracts/openapi.yaml` (file của Khánh) còn suy luận Big-O chưa khớp timings và gợi ý lộ hướng giải; Long góp ý cho Khánh qua comment kèm bản sửa đề xuất; Khánh quyết định có sửa hay không.
- [x] Swagger/Prism chạy được và có ba operations minh họa luồng consumer: ảnh `docs/evidence/01..06-*.png` (PR #27). Hợp đồng AI nội bộ chạy được bằng Prism 5 (health 200, thiếu key 401, sinh đề 200, input sai 422, analyze 200, 503 kèm Retry-After).
- [x] Bằng chứng contribution, phần slide nhóm và báo cáo tiến độ đã cập nhật: PR #23, slide 5–7 trong `docs/presentation/AlgoBloom_W12_Slide.pptx`, báo cáo nhóm `docs/progress-report-w12.md`.

## 4. Cổng nộp bài
Chỉ báo hoàn thành thiết kế sau khi review phù hợp. Chỉ đóng #3 khi đạt DoD issue, bao gồm evidence API thật. Mock được chấp nhận cho demo thiết kế T12 nhưng không thay DoD gọi model thật của #3.

Bộ tài liệu được công bố theo từng commit trong PR #23 để review. Không đưa paper/PDF nguồn, bản trích xuất, ảnh nguồn hoặc thông tin bí mật vào bộ bàn giao. Việc công bố tài liệu không tự hoàn tất các hạng mục thực thi.
