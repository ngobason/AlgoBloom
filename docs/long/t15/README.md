# Tài liệu T15 của Long — Final Defense giai đoạn 2

Ngày: 01/12/2026. Trạng thái: chuẩn bị trên nhánh `feat/w14-long-ai-quality`, đã push, chưa mở PR. Số đo tải chỉ dùng mock (`MOCK_AI=true`); độ trễ khi gọi model thật xem `04-performance.md` mục 5.

Cột cuối là mục trong hướng dẫn báo cáo Tuần 15: A.1 kiểm thử và hiệu năng, A.2 security review, A.3 vòng đời API, A.4 API as a product, A.5 tổng kết và đóng góp cá nhân.

| Tệp | Nội dung | Yêu cầu T15 tương ứng |
|---|---|---|
| [01-security-review.md](01-security-review.md) | Xác thực, kiểm tra đầu vào, secret, prompt injection, rate limit, rủi ro | A.2 |
| [02-lifecycle-va-versioning.md](02-lifecycle-va-versioning.md) | Quy tắc tương thích, kịch bản v1 → v2, đổi model, quy trình release | A.3 |
| [03-runbook.md](03-runbook.md) | Kiểm tra nhanh, sự cố thường gặp, đổi key, dự phòng khi demo, theo dõi | A.3 (vận hành), A.4 (developer experience) |
| [04-performance.md](04-performance.md) | Điều kiện đo, p50/p95, throughput, lỗi; một vấn đề hiệu năng và cải tiến có đo trước/sau | A.1 |
| [05-api-product-va-quickstart.md](05-api-product-va-quickstart.md) | Giá trị cho consumer, chỉ số thành công, quickstart có curl, luồng tích hợp, hướng phát triển | A.4 |
| [06-tong-ket-va-dong-gop.md](06-tong-ket-va-dong-gop.md) | Yêu cầu ban đầu so với kết quả, hạn chế, đóng góp của Long (commit, PR, review) | A.5 |
