# Tài liệu T14 của Long — Technical Evaluation giai đoạn 1

Ngày: 01/12/2026. Trạng thái: code trên nhánh `feat/w14-long-ai-quality`, đã push, chưa mở PR, chưa review. Đã gọi model thật (kết quả ở `services/ai-service/evaluation/results/`). Phần tích hợp với Gateway/Judge thật chưa có bằng chứng.

Cột cuối là mục trong hướng dẫn báo cáo Tuần 14: A.1 chức năng và API design, A.2 chất lượng code và kiến trúc, A.3 tài liệu và kiểm thử, A.4 môi trường chạy thử, B sản phẩm phải nộp, C demo.

| Tệp | Nội dung | Yêu cầu T14 tương ứng |
|---|---|---|
| [01-kien-truc-va-design-pattern.md](01-kien-truc-va-design-pattern.md) | Tổ chức module, pattern đã triển khai, trade-off, thay đổi so với T12 | A.1 (design pattern), A.2 (chất lượng code và kiến trúc) |
| [02-test-report.md](02-test-report.md) | Số test, coverage, contract test, lỗi đã sửa, phần chưa kiểm thử | A.3 (tài liệu và kiểm thử), B (test report) |
| [03-kich-ban-demo.md](03-kich-ban-demo.md) | Kịch bản demo phần AI: use case, pattern, request thành công và lỗi, chạy test, phương án dự phòng | A.4, C |

Hợp đồng và hướng dẫn chạy: [`services/ai-service/openapi.yaml`](../../../services/ai-service/openapi.yaml), [`services/ai-service/README.md`](../../../services/ai-service/README.md). Tài liệu chất lượng cho T15 nằm ở [`../t15/`](../t15/README.md).
