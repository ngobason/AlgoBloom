# Đề xuất cập nhật README — AlgoBloom W15

**Người đề xuất:** Sơn — Client SPA & Presentation / Issue #60  
**Ngày:** 13/12/2026  
**Trạng thái:** đề xuất độc lập, chưa áp dụng vào tài liệu chung.

## 1. Phạm vi

Audit `README.md`, `frontend/README.md`, `.env.example`, `frontend/.env.example`, `frontend/package.json`, `docker-compose.yml`, `scripts/seed-demo-testdata.sh` và các phần tài liệu AI Quickstart/Runbook đã đọc. Không sửa trực tiếp file của nhóm. Hướng dẫn bổ sung: [Frontend Quickstart & Public API Consumer Guide](frontend-quickstart.md).

Baseline đối chiếu: `a742c4a` và [PR #63](https://github.com/thep1ckaxe91/AlgoBloom/pull/63), gồm code `9b005ed` và evidence `a613c8c`. Các mô tả chức năng/số liệu W15 bên dưới chỉ nên đưa vào phần giới thiệu main sau khi PR #63 được tích hợp và xác nhận lại. Các sửa lỗi diễn giải cấu hình có thể xem xét độc lập nếu main vẫn giữ cấu hình đã audit.

## 2. Đề xuất cho README chính

| Vị trí | Hiện trạng | Đề xuất |
|---|---|---|
| §3 — Yêu cầu môi trường | Node.js 22+ | Ghi Node.js 22.x từ 22.13.0 hoặc 24+ theo `frontend/package.json`; phân biệt local tests với chạy Docker. |
| §3.1 — Cấu hình môi trường | Lệnh `cp` có thể ghi đè `.env` | Thêm cách copy có điều kiện; mặc định AI Mock, không cần provider key; không commit secret. |
| §3.2 — Startup | Full profile 7 service | Giữ lệnh hiện có; bổ sung health check, hướng dẫn PowerShell, phân biệt Swagger là service thứ bảy. |
| §3.2 — Network | PostgreSQL/Redis được mô tả trong mạng nội bộ | Làm rõ Compose dev hiện publish 5432/6379 ra host, không phải cấu hình production; AI không publish port. |
| §3.2 — Seed | Script được ghi là tùy chọn | Nói rõ cần testcase khi Submit vào đề seed; Generate/Verify là phương án khác. |
| §3.3 — Reset | `down -v` xóa dữ liệu | Thêm `stop` cho shutdown thông thường, giữ cảnh báo reset mất dữ liệu. Không cam kết thời gian reset cho mọi môi trường. |
| §4.1 — Frontend tests | 454 tests | Sau khi tích hợp PR #63 và xác nhận baseline, ghi kết quả W15 630/630; hoặc bỏ số cố định khỏi lệnh test. |
| §5 — Fallback | AI Mock / Prism | Giữ phân biệt Mock toàn HTTP với full stack chỉ mock AI; không khẳng định mọi thành phần chạy offline nếu images/assets chưa được tải. |

### Đoạn bổ sung đề xuất (không tự áp dụng)

> Frontend W15 cung cấp Student Problem Catalog (lọc nhiều tags, difficulty, sort, pagination), Teacher Studio với searchable TagMultiSelect và Progressive Socratic Hints. Tất cả dùng Public API hiện có qua Gateway. Xem `docs/son/t15/frontend-quickstart.md` để khởi động, demo và sử dụng API. Kết quả nghiệm thu trên PR #63: 630/630 automated tests, lint 0 errors/0 warnings, production build PASS, 36/36 tiêu chí Browser E2E thủ công ở chế độ Full Stack AI Mock. Đây không phải nghiệm thu W15 với Live AI Provider.

## 3. Đề xuất cho frontend/README.md

| Vị trí | Đề xuất |
|---|---|
| Architectural Constraints | Giữ API boundary, polling, ETag, on-demand Analyze. |
| Live Gateway quickstart | Giữ core stack; bổ sung link Quickstart full stack và Student/Teacher journeys. |
| Choose the test mode | Thay mô tả Full E2E chưa nghiệm thu trên baseline cũ bằng số liệu W14/W15 có nguồn và ghi rõ AI mode. Không gộp Browser HTTP Mock với Full Stack AI Mock. |
| Frontend checks | Giữ các script có sẵn; ghi 630 tests đã PASS trên PR #63. Không tuyên bố browser acceptance harness đã chạy lại nếu chưa thực hiện. |
| Troubleshooting — CORS | Sửa câu Compose không forward `CORS_ALLOWED_ORIGINS`: cấu hình hiện audit đã forward. `localhost` và `127.0.0.1` là hai origin khác nhau. |
| Troubleshooting — Stop services | Bổ sung `docker compose --profile full stop`; dùng đúng `-p` và Compose files với stack riêng. |
| MVP Screens | Thêm Student Problem Catalog, cập nhật TagMultiSelect và progressive disclosure tối đa 4 guiding questions, không thêm API calls. |

### Đoạn bổ sung đề xuất cho danh sách màn hình

> Student Problem Catalog (STUDENT): sử dụng GET `/api/v1/problems` và GET `/api/v1/tags`, lọc tags theo AND, difficulty chính xác, sort và pagination phía server; mở Workspace bằng Problem UUID. Teacher Studio tái sử dụng searchable TagMultiSelect với 1–4 tags. Big-O Drawer hiển thị guiding questions theo từng bước, tối đa 4 câu, không gọi thêm API khi nhấn Gợi ý tiếp.

## 4. Ranh giới và các điểm cần xác nhận khi tích hợp

- Tài liệu này là đề xuất; chưa thay đổi README chung, OpenAPI, Compose, Backend hoặc dependency. Không cần đưa vào PR #63 đang review.
- API nội bộ, provider, quota, SLO và runbook AI tham chiếu [tài liệu Long](../../long/t15/05-api-product-va-quickstart.md) và [Runbook](../../long/t15/03-runbook.md), không viết lại. Bằng chứng Live AI W14 của Long không đồng nghĩa W15 Frontend đã chạy lại Live AI.
- W15 Full Stack AI Mock đã được nghiệm thu với 6 containers và Vite; Swagger UI W15, fresh-clone startup, script seed và các ví dụ curl mới chưa được chạy lại riêng trong E.1.
- Script seed chỉ kiểm tra khi sinh file mới; nếu `init.yml` và `data.zip` tồn tại thì skip, không bảo đảm file cũ còn hợp lệ.
- Source review PR #63 còn một P3 focus khi xóa chip, đã defer. Không gọi đây là chứng nhận security toàn hệ thống.
- Khi nhóm tích hợp: đối chiếu lại main/PR status, số test, nội dung README mới nhất, link Quickstart/evidence và cấu hình thực tế. Chỉ áp dụng các thay đổi đã được đồng thuận.

## 5. Tham chiếu

- [README chung](../../../README.md)
- [Frontend README](../../../frontend/README.md)
- [Public OpenAPI](../../../contracts/openapi.yaml)
- [Docker Compose](../../../docker-compose.yml)
- [Seed script](../../../scripts/seed-demo-testdata.sh)
- [PR #63 — Frontend W15](https://github.com/thep1ckaxe91/AlgoBloom/pull/63)
