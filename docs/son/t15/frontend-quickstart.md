# AlgoBloom — Frontend Quickstart & Public API Consumer Guide

**Tuần 15 / Issue #60 — Sơn (Client SPA & Presentation)**  
**Trạng thái:** tài liệu đề xuất, ngày 13/12/2026.

Hướng dẫn này bổ sung phần Client SPA và Public API cho [README chung](../../../README.md) và [Frontend README](../../../frontend/README.md). Không thay thế hợp đồng [OpenAPI](../../../contracts/openapi.yaml) hoặc [AI Quickstart của Long](../../long/t15/05-api-product-va-quickstart.md).

## 1. Phạm vi và baseline

- Baseline nghiệm thu W15: `a742c4a`; code Frontend `9b005ed`; evidence `a613c8c`, thuộc [PR #63](https://github.com/thep1ckaxe91/AlgoBloom/pull/63).
- Catalog, TagMultiSelect mới và Progressive Socratic Hints yêu cầu code của PR #63 hoặc bản main đã tích hợp PR này. Không giả định chúng đã có trên main.
- Chế độ demo ưu tiên: Gateway, PostgreSQL, Redis, Verify Worker và Judge Worker thật; AI Service chạy `MOCK_AI=true`. Đây không phải Browser HTTP Mock và cũng không phải Live AI Provider.
- Kết quả W15: 630/630 automated tests, lint 0 errors/0 warnings, TypeScript/build PASS, 36/36 tiêu chí Browser E2E thủ công. Các số liệu thuộc baseline nghiệm thu nêu trên, không phải kết quả fresh clone hay main sau merge.

## 2. Yêu cầu môi trường

- Git, Docker Engine hoặc Docker Desktop với Docker Compose v2 hỗ trợ `dockerfile_inline`.
- Node.js 22.x từ 22.13.0 hoặc Node.js 24.0.0 trở lên, npm (theo `frontend/package.json`).
- Trình duyệt hiện đại. Chrome/Edge nếu chạy browser acceptance harness.
- PowerShell để khởi động trên Windows; Git Bash hoặc Bash tương thích Docker CLI để chạy script `.sh` và các ví dụ curl bên dưới.
- Go/Python local không bắt buộc khi chỉ chạy backend bằng Docker và Frontend bằng npm.

## 3. Cấu hình và khởi động

### 3.1. Môi trường local mới

Clone repository nếu chưa có. Chọn revision đã chứa PR #63 nếu cần thử toàn bộ UX W15; nếu PR chưa merge, có thể dùng nhánh PR trong bản checkout riêng. Không chạy các lệnh clone/checkout lại trên working tree đang làm việc.

Từ thư mục gốc của repo, dùng PowerShell:

```powershell
if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
```

Trong `.env`, kiểm tra `MOCK_AI=true`; giữ `GEMINI_API_KEY` và `OPENROUTER_API_KEY` trống nếu chỉ demo Mock. `INTERNAL_API_KEY` phải có cùng giá trị cho Gateway và AI Service (Compose dùng cùng một biến). Không ghi đè `.env` hiện có, không commit hoặc chia sẻ secret. Các giá trị mặc định trong template chỉ dành cho local development; không dùng nguyên trạng cho production. Biến môi trường shell có thể ghi đè giá trị từ `.env`.

```powershell
docker compose --profile full up -d --build --wait
docker compose --profile full ps
curl.exe --fail http://localhost:8000/health
docker compose --profile full exec -T gateway printenv MOCK_AI
docker compose --profile full exec -T ai-service printenv MOCK_AI
```

Kỳ vọng Gateway trả HTTP 200 với `status: ok`; hai lệnh cuối trả `true`. Health Gateway không thay thế kiểm thử Generate/Judge/Analyze. Full profile mặc định gồm 7 service, kể cả Swagger UI.

| Thành phần | Địa chỉ / truy cập mặc định |
|---|---|
| Gateway | `http://localhost:8000`, Public API `/api/v1` |
| Swagger UI | `http://localhost:8080` |
| Frontend SPA | `http://localhost:5173` (khởi động riêng) |
| PostgreSQL / Redis | Compose mặc định publish host ports 5432 / 6379; chỉ dùng cho local development |
| AI Service | `ai-service:8001` trong Docker network, không publish host port |
| Judge / Verify Workers | Redis Streams trong broker network, không có host HTTP API |

Nếu đổi `GATEWAY_PORT`, dùng port mới cho cả health check, API URL của Frontend và Swagger nếu cần. Không mở các cổng development ra Internet. Cấu hình Compose hiện truyền `CORS_ALLOWED_ORIGINS` sang Gateway; với allowlist, khai báo đúng scheme, hostname và port của SPA.

### 3.2. Khôi phục môi trường đã nghiệm thu W15 (chỉ khi đã có project và images)

W15 sử dụng project riêng `algobloom-w15-catalog`, với sáu service (không có Swagger UI trong lượt nghiệm thu này):

```powershell
docker compose -p algobloom-w15-catalog --profile full up -d --no-build --wait postgres redis gateway ai-service judge-verify-worker judge-worker
docker compose -p algobloom-w15-catalog --profile full ps
curl.exe --fail http://localhost:8000/health
docker compose -p algobloom-w15-catalog --profile full exec -T gateway printenv MOCK_AI
docker compose -p algobloom-w15-catalog --profile full exec -T ai-service printenv MOCK_AI
```

Chỉ dùng `--no-build` khi images đúng revision đã được build. Với stack đang chạy, không tạo thêm project có cùng `container_name` hoặc host ports. Nếu cần Swagger cho project này, có thể khởi động thêm `swagger-ui` bằng cùng `-p` (chưa nghiệm thu riêng trong W15). Dùng cùng project name và Compose files cho mọi thao tác để tránh nhầm volumes. Trước khi khởi động, xác nhận cấu hình publish ports phù hợp môi trường local.

### 3.3. Khởi động Frontend

Mở PowerShell thứ hai tại repo:

```powershell
cd frontend
npm.cmd ci
$env:VITE_API_BASE_URL = 'http://localhost:8000'
npm.cmd run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Mở `http://localhost:5173`. Có thể cấu hình URL tương đương trong `frontend/.env.local`; restart Vite sau khi đổi. `VITE_*` là giá trị public trong bundle, không đặt API keys hoặc backend credentials tại đây. Client tự thêm `/api/v1` khi cần.

## 4. Sử dụng sản phẩm

### 4.1. Teacher — Generate và xuất bản đề

1. Đăng ký/đăng nhập với role Teacher; vào Studio.
2. Tìm và chọn từ 1–4 tags bằng dropdown; cấu hình difficulty 800–3500 và các trường theo validation UI.
3. Nhấn Generate một lần. Frontend nhận job (`202 Accepted`) và polling có giới hạn; không coi 202 là đã hoàn thành.
4. Chờ xác minh. Chỉ sử dụng đề đã `PUBLISHED` sau khi job `COMPLETED` và kết quả xác minh thành công. Nếu lỗi hoặc timeout, xem trạng thái job; không liên tục gửi lại request Generate.
5. Ghi lại Problem UUID nếu cần mở Workspace trực tiếp.

### 4.2. Student — Catalog, Workspace và Judge

1. Đăng xuất Teacher, đăng nhập Student; mở Problem Catalog (`#/student/problems`).
2. Tìm tag theo tên/slug, chọn nhiều tag (AND), chọn difficulty chính xác hoặc để trống, chọn sort rồi Apply. Có Reset, Refresh, Retry và phân trang.
3. Chọn đề đã xuất bản để vào Workspace; vẫn có thể dùng UUID thủ công theo UI hiện có.
4. Chọn ngôn ngữ, nhập code, kiểm tra syntax/format nếu cần, nhấn Submit. Theo dõi job và bảng kết quả từng subtask.
5. Chỉ Submit đối với đề có testcase hợp lệ. Các fixture tạo riêng để kiểm thử Catalog không phải đề đã Verify.

### 4.3. Student — Big-O Analysis và Progressive Hints

- Sau khi bài nộp có kết quả đủ điều kiện, nhấn Analyze Big-O & Hint. Analyze là on-demand, không tự gọi khi Judge hoàn tất.
- Drawer hiển thị độ phức tạp, nhận xét, gợi ý và câu hỏi dẫn dắt. Nếu có câu hỏi, hiển thị câu đầu tiên; mỗi lần nhấn Gợi ý tiếp mở thêm một câu, tối đa 4 câu, không phát sinh HTTP request mới.
- Khi đóng/mở lại Drawer hoặc đổi analysis, submission, problem, tiến độ mở câu hỏi được reset. Cache hit có thể hiển thị `Cached`.
- Compile Error hoặc kết quả Judge không đủ điều kiện không được dùng để yêu cầu Big-O Analysis. AI Mock có thể không phản ánh chính xác timing thực tế; không dùng nội dung mock để kết luận chất lượng model thật.

## 5. Public API dưới góc nhìn người tiêu thụ

**API boundary:** SPA chỉ giao tiếp với Gateway. Không gọi Redis, PostgreSQL hoặc `/internal/ai/*` trực tiếp. Hợp đồng public là `contracts/openapi.yaml`; kiểm tra schema, security và status codes ở Swagger UI hoặc file hợp đồng trước khi tích hợp client riêng.

| Method / path (prefix `/api/v1`) | Mục đích |
|---|---|
| `GET /tags` | Danh mục tags, có thể dùng để xây bộ lọc |
| `GET /problems` | Catalog đề PUBLISHED; Student UI dùng access token |
| `GET /problems/{problemId}` | Chi tiết đề; hỗ trợ ETag/304 |
| `POST /problems/generate` | Teacher tạo đề từ intent; trả 202 và job ID |
| `GET /jobs/{jobId}` | Poll trạng thái tác vụ theo quyền truy cập |
| `POST /submissions` | Student nộp code; trả 202 và job ID |
| `GET /submissions/{submissionId}` | Kết quả Judge; hỗ trợ ETag/304 |
| `POST /submissions/{submissionId}/analyze` | Analyze theo yêu cầu, không gọi tự động |

### Ví dụ Catalog bằng Git Bash

Dùng access token hợp lệ của tài khoản Student (đăng nhập qua Public API theo schema OpenAPI). Không dùng internal API key thay access token và không chia sẻ token trong log/ảnh. Ví dụ chỉ đọc dữ liệu, không tạo job hoặc gọi AI:

```bash
BASE_URL=http://localhost:8000/api/v1
curl --fail-with-body "$BASE_URL/tags"
read -r -s -p 'Student access token: ' ACCESS_TOKEN; echo
curl --fail-with-body --get "$BASE_URL/problems" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  --data-urlencode 'page=1' \
  --data-urlencode 'limit=20' \
  --data-urlencode 'tags=dp,binary-search' \
  --data-urlencode 'difficulty=1600' \
  --data-urlencode 'sort=created_at:desc'
unset ACCESS_TOKEN
```

Catalog hỗ trợ page từ 1, limit 1–100, tags phân cách dấu phẩy theo AND, difficulty số nguyên 800–3500. Sort: `created_at:desc`, `created_at:asc`, `difficulty:asc`, `difficulty:desc`. Kết quả rỗng là hợp lệ; không giả định có đề khớp bộ lọc trên DB mới.

### Quy ước xử lý của client

- `202`: đọc job ID theo schema và polling có giới hạn đến trạng thái kết thúc, xử lý FAILED và lỗi mạng.
- `401` / `403`: phân biệt thiếu/hết phiên và không có quyền; bảo vệ dữ liệu bằng Gateway RBAC, không chỉ bằng route guard ở UI.
- `304`: tái sử dụng representation đã cache khi ETag phù hợp; không parse body rỗng như JSON mới.
- `422` và các lỗi validation: đọc lỗi theo contract, sửa input; không retry mù quáng.
- `429`: tôn trọng Retry-After nếu server gửi; không tự động lặp các thao tác tốn tài nguyên.

Không cung cấp API mới: W15 chỉ thay đổi Client SPA trên hợp đồng hiện có. Không có search theo tên đề, AC/WA badge, `GET /students` mới hoặc adaptive difficulty enforcement phía Gateway trong phạm vi W15 Frontend.

## 6. Troubleshooting

| Dấu hiệu | Kiểm tra / xử lý |
|---|---|
| Gateway không healthy | `docker compose ps`, log Gateway/Postgres/Redis; dùng đúng project name |
| Port đã được dùng / container name conflict | Kiểm tra `docker ps`; không dừng project khác hoặc xóa volumes tùy tiện |
| CORS hoặc SPA gọi sai API | Kiểm tra `VITE_API_BASE_URL`, origin chính xác, `CORS_ALLOWED_ORIGINS`; restart Vite |
| Phiên cũ không còn hợp lệ | Đăng xuất và đăng nhập lại đúng API origin |
| GET bị cancel trong dev | React StrictMode có thể hủy request đầu; kiểm tra request thay thế trước khi kết luận lỗi |
| Catalog rỗng | Reset filters, kiểm tra trạng thái PUBLISHED và seed dữ liệu |
| Generate/Analyze lỗi quota hoặc network | Kiểm tra Mock/Live, xem [AI Runbook](../../long/t15/03-runbook.md); không bật provider thật chỉ để thử UI |
| Judge trả IE | Kiểm tra testcase của đúng UUID trong problems volume; không quy kết là lỗi thuật toán học sinh |

### Testcase cho đề seed Longest Increasing Energy Chain

Seed SQL tạo bản ghi đề `33333333-3333-4333-8333-333333333301`, không đảm bảo sẵn `init.yml` và `data.zip` trong volume. Script `scripts/seed-demo-testdata.sh` chuẩn bị dữ liệu cho đúng đề này. Chạy từ repo root bằng Bash sau khi stack Full hoặc Workers sẵn sàng, nếu muốn Submit vào đề seed:

```bash
# Project Compose mặc định (nếu đó là stack đang sử dụng)
bash scripts/seed-demo-testdata.sh
# HOẶC project W15 đã tồn tại (không chạy cả hai)
COMPOSE_PROJECT_NAME=algobloom-w15-catalog bash scripts/seed-demo-testdata.sh
```

Script chạy container Verify Worker tạm thời, dùng volume của project tương ứng, tạo 4 tiers (mặc định 3 cases/tier) và gọi `dmoj-cli` để self-check lời giải tham chiếu khi tạo mới. Nếu cả hai file đã tồn tại, script thoát sớm với `OK: Seed testdata already present ...`, không kiểm tra lại nội dung. Nếu script thất bại hoặc file có sẵn nhưng vẫn IE, xem log và dùng đề đã Generate/Verify; không xóa toàn bộ volume để xử lý một đề. Script đã được đọc ở E.1, chưa chạy lại hoặc nghiệm thu riêng trên fresh clone ở checkpoint này.

## 7. Kiểm thử và giới hạn xác nhận

Từ `frontend/`:

```powershell
npm.cmd run lint
npm.cmd test
npm.cmd run build
```

Các mode cần phân biệt:

| Mode | Ý nghĩa |
|---|---|
| Browser HTTP Mock / Prism | Fixture ở biên HTTP; không chứng minh backend thật |
| Full Stack AI Mock | Gateway/DB/Redis/Judge thật, chỉ AI trả fixture; W15 PR #63 đã nghiệm thu thủ công 36/36 tiêu chí |
| Live AI Provider | Gọi provider thật; tài liệu và bằng chứng W14 của Long được lưu riêng, W15 Frontend chưa chạy lại chế độ này |

Xem [PR #63 và evidence](https://github.com/thep1ckaxe91/AlgoBloom/pull/63) (7 ảnh). Source review có một P3 về focus khi xóa tag chip bằng bàn phím, được defer; không có blocking finding trong review đó. Browser acceptance script Big-O đã cập nhật nhưng chưa chạy lại trong W15; manual full-stack browser E2E đã thực hiện. Fresh clone Quickstart và Swagger UI W15 chưa được kiểm thử riêng. Các lệnh khởi động mới và ví dụ curl là hướng dẫn dựa trên README, Compose và contract đã audit, không phải tất cả đã được thực thi lại ở E.1.

## 8. Dừng hệ thống, giữ dữ liệu

Dừng Vite bằng Ctrl+C. Từ repo root, chọn đúng project đang sử dụng:

```powershell
# Project mặc định
docker compose --profile full stop
# HOẶC project W15
docker compose -p algobloom-w15-catalog --profile full stop
```

`stop` giữ lại volumes PostgreSQL, Redis và testcase. Không dùng `down -v`, `volume prune` hoặc reset Docker để dừng phiên làm việc thông thường. Chỉ reset dữ liệu khi chủ động chấp nhận mất toàn bộ dữ liệu local của project và đã xác nhận đúng volumes.
