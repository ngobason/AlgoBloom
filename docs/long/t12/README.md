# Tài liệu T12 của Long

Ngày: 24/11/2026, cập nhật 29/11/2026. Trạng thái: đã merge trong PR #23; chưa có runtime hoặc kết quả gọi model thật (chuyển sang #11/#12).

Bộ này chuẩn bị phần thiết kế và báo cáo của Long cho Design Review T12. Chưa triển khai runtime T13 và chưa gọi model thật.

| Tệp | Mục đích |
|---|---|
| [01-thiet-ke-ai.md](01-thiet-ke-ai.md) | Quyết định công nghệ, ranh giới SOA, hợp đồng và tình huống lỗi |
| [02-prompt-va-payload.md](02-prompt-va-payload.md) | Prompt thiết kế, mẫu request, quy trình kiểm chứng API thật |
| [03-demo-va-trinh-bay.md](03-demo-va-trinh-bay.md) | Kịch bản demo nhóm và phần trình bày AI của Long |
| [04-bao-cao-tien-do.md](04-bao-cao-tien-do.md) | Báo cáo tiến độ để xem xét trước khi nộp |
| [05-checklist-nghiem-thu.md](05-checklist-nghiem-thu.md) | Việc ưu tiên, bằng chứng và các điểm cần chốt |
| `examples/*.request.json` | Mẫu input được soạn thủ công; không phải response từ model |

## Cách xem
Đọc thiết kế trước, rồi kiểm tra prompt và kịch bản demo. Chỉ thay trạng thái pending sau khi có output thực thi và người kiểm tra. Bộ tài liệu được merge qua [PR #23](https://github.com/thep1ckaxe91/AlgoBloom/pull/23). Hợp đồng AI nội bộ có OpenAPI riêng tại [`services/ai-service/openapi.yaml`](../../../services/ai-service/openapi.yaml), mock bằng Prism ở cổng 4011; JSON Schema không đổi.

## Phạm vi
P0 gồm sinh bài, phân tích độ phức tạp/gợi ý, auth nội bộ, schema, bounded retry và mock có nhãn. P1/P2/nghiên cứu giữ làm hướng phát triển sau MVP. Không kèm paper, PDF yêu cầu, nội dung trích xuất, ảnh nguồn hoặc secret.
