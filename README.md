# AlgoBloom — Hệ thống Online Judge Tích hợp AI Sư phạm

**AlgoBloom** là hệ thống chấm bài lập trình trực tuyến tăng cường AI (AI-Augmented Online Judge) được thiết kế theo kiến trúc hướng dịch vụ (**SOA — Gateway Orchestration**), giải quyết hai khoảng trống lớn của các hệ thống OJ truyền thống (Codeforces, LeetCode, DMOJ):

1. **Teacher Intent-Driven Problem Studio:** Giáo viên chọn tổ hợp thẻ thuật toán (chuẩn Codeforces) + độ khó mục tiêu (+ hồ sơ điểm yếu học sinh tùy chọn) thay vì viết prompt tự do. Hệ thống tự động sinh đề bài, mã nguồn sinh test (`generator.py`) và lời giải tối ưu C++ (`reference.cpp`), sau đó **tự xác minh trong sandbox cô lập (`cptbox`)** qua 4 tầng kích thước dữ liệu ($N = 10^2, 10^3, 10^4, 10^5$) trước khi xuất bản.
2. **Student Empirical Big-O & Socratic Hint Coach:** Bài nộp của học sinh được chấm trên 4 subtask phân tầng trong `cptbox` để đo thời gian thực nghiệm và xác định "vách đá TLE". Khi học sinh chủ động bấm nút yêu cầu phân tích (on-demand), AI kết hợp mã nguồn và số liệu thời gian thực tế để chẩn đoán độ phức tạp Big-O hiện tại so với mục tiêu và đưa ra gợi ý theo phương pháp Socratic mà không làm lộ lời giải hoàn chỉnh.

---

## 1. Kiến trúc SOA (Gateway Orchestration — Option A)

- **`frontend/` (Client SPA — React 19 + TypeScript):** `@monaco-editor/react` + **Client-side Tree-sitter WASM Syntax Gate (C++, Python) + Client Formatter (`clang-format`/`ruff` WASM)** (không Backend Full LSP). Giao tiếp duy nhất với Core Gateway qua `/api/v1/*`.
- **`services/gateway/` (Core Gateway & Orchestrator — Go + PostgreSQL 16 + Redis 7):** Thành phần **duy nhất** sở hữu cơ sở dữ liệu PostgreSQL (7 bảng `public`). Phụ trách JWT/RBAC (`TEACHER`, `STUDENT`), Redis TTL refresh token với `GETDEL` rotation & family revocation, Catalog + weak `ETag`/`304`, Student Weakness Profiler, điều phối tác vụ bất đồng bộ `202 Accepted`, **Server-side Canonicalizer + SHA-256 + `singleflight` + CE Gate (`422`)**, gọi nội bộ tới AI Service và tiêu thụ kết quả từ Redis Streams.
- **`services/ai-service/` (AI Pedagogical Service — Python FastAPI):** Dịch vụ nội bộ cổng `:8001` (không publish ra host, bảo vệ bởi `X-Internal-API-Key`), JSON Schema validation đầu vào/đầu ra, exponential backoff + full jitter cho `429`/`503` và chế độ giả lập xác định `MOCK_AI=true`.
- **`services/judge-worker/` (Judge Infra — Go + `DMOJ/judge-server@1245dc4` `cptbox`):** Hai worker kéo job qua Redis Streams (`verify_jobs` → `verify_results`, `judge_jobs` → `judge_results`) dùng `XADD`/`XREADGROUP`/`XACK`. Image đa kiến trúc (`debian:trixie-slim`, `GCC 14.2` C++14/17/20, `Python 3.13.5`, `~589 MB`), hoàn toàn stateless, **ZERO database credentials/drivers**, cô lập trên mạng `broker_net` (`internal: true`). Worker xác minh mount `/data/problems:rw`; worker chấm bài chỉ mount `:ro`.

---

## 2. Phân công Thành viên (4 Thành viên)

| Thành viên | Vai trò chính | Phạm vi sở hữu trong Repo |
| :--- | :--- | :--- |
| **Nam** (`@thep1ckaxe91`) | Tech Lead, Judge Infra & Redis Broker | `docker-compose.yml`, `contracts/redis-schemas.json`, `services/judge-worker/`, `scripts/verify-*.sh` |
| **Khánh** (`@namnkahn1607`) | Core Gateway, Auth & PostgreSQL | `contracts/openapi.yaml`, `services/gateway/`, PostgreSQL migrations/seed, Postman tests |
| **Long** (`@LongSei`) | AI Pedagogical Service | `services/ai-service/`, internal `openapi.yaml`, JSON Schemas, Gemini/OpenRouter + evals |
| **Sơn** (`@ngobason`) | Client SPA & Presentation | `frontend/`, `docs/project-brief.md`, wireframes, slides & báo cáo tiến độ |

---

## 3. Cài đặt, Khởi chạy & Khôi phục Dữ liệu (Reproducible Setup)

### Yêu cầu môi trường
- **Docker** & **Docker Compose v2** (Linux / Docker Desktop)
- Tùy chọn để chạy local unit tests/FE: **Go 1.22+**, **Python 3.12 + `uv`**, **Node.js 22+ / npm**

### 3.1. Cấu hình biến môi trường
```bash
git clone https://github.com/thep1ckaxe91/AlgoBloom.git
cd AlgoBloom
cp .env.example .env
```
*(Mặc định `.env.example` đặt `MOCK_AI=true` để chạy ổn định offline. Khi chạy live Gemini, đặt `MOCK_AI=false` và điền `GEMINI_API_KEY` trong `.env` — tuyệt đối không commit `.env`.)*

### 3.2. Khởi chạy Full-Stack MVP (Tất cả 7 dịch vụ)
```bash
docker compose --profile full up -d --build --wait
docker compose --profile full ps
# Tùy chọn: tạo & tự xác minh testdata cho đề mẫu Longest Increasing Energy Chain (002_seed.sql)
./scripts/seed-demo-testdata.sh
```
Các endpoint sau khi khởi động:
- **Core Go Gateway:** `http://localhost:8000` (`GET /health`)
- **Swagger UI:** `http://localhost:8080` *(mặc định trỏ về `http://localhost:8000`)*
- **PostgreSQL 16:** tự động áp dụng `001_init.sql` (7 bảng) & `002_seed.sql` (tài khoản mẫu, 8 tags, 1 đề bài mẫu) trong mạng nội bộ `db_net`
- **Redis 7:** Streams broker + TTL refresh store trong mạng nội bộ `broker_net`
- **AI Service (`:8001` nội bộ):** mạng `ai_net`
- **Judge Verify Worker (`:rw`) & Judge Worker (`:ro`):** mạng `broker_net` (`internal: true`)

Khởi chạy Frontend SPA (từ thư mục `frontend/`):
```bash
cd frontend
npm ci
VITE_API_BASE_URL=http://localhost:8000 npm run dev
# Mở trình duyệt tại http://localhost:5173
```

### 3.3. Khôi phục dữ liệu sạch (Deterministic DB & Volume Reset)
```bash
docker compose --profile full down -v --remove-orphans
docker compose --profile full up -d --wait
```
Lệnh `-v` xóa sạch `pg_data`, `redis_data`, `problems_data` và tái tạo lại dữ liệu seed gốc trong < 30 giây.

---

## 4. Chạy Kiểm thử Tự động & Coverage (Automated Test Suites)

### 4.1. Unit & Integration Tests từng dịch vụ
```bash
# 1. Core Gateway (Go — unit tests + coverage)
(cd services/gateway && go vet ./... && go test -v -race -cover ./...)

# 2. Judge Worker (Go — parser, verify/judge handlers, Redis Streams + coverage)
(cd services/judge-worker && go vet ./... && go test -v -race -cover ./...)

# 3. AI Pedagogical Service (Python FastAPI — pytest)
(cd services/ai-service && uv run pytest -v)

# 4. Frontend SPA (React + Tree-sitter WASM — lint, 454 tests, production build)
(cd frontend && npm run lint && npm test && npm run build)
```

### 4.2. Self-Test Hạ tầng & Full-Stack End-to-End MVP
```bash
# Kiểm chứng Compose core stack (Postgres 7 bảng + Redis + Gateway + Swagger)
./scripts/verify-dev-stack.sh

# Kiểm chứng cô lập sandbox cptbox (AC/TLE/CE/Python3 + ZERO DB credentials/drivers)
./scripts/verify-cptbox-spike.sh

# Kiểm chứng E2E 100% MVP đầu-cuối (sinh đề -> tự xác minh cptbox 4 tầng -> nộp O(N^2) TLE + O(N log N) AC + CE 422 Gate + ai_cache)
./scripts/verify-full-mvp.sh
```

### 4.3. Postman Collection
Import [tests/postman/algobloom-w13-gateway.postman_collection.json](tests/postman/algobloom-w13-gateway.postman_collection.json) vào Postman (`base_url = http://localhost:8000`) để chạy tuần tự luồng happy path + negative cases (`401`, `403`, `422`, `304`).

---

## 5. Phương án Demo Dự phòng (Fallback Plan Khi Gặp Sự cố Mạng / Quota)

1. **Mất mạng / Chặn DNS khi build Docker tại lớp học:**
   - Pre-build sẵn toàn bộ image trước giờ báo cáo: `docker compose --profile full build`.
   - Nếu `go mod download` bị timeout DNS trên mạng trường (lỗi `192.168.65.7:53`), đặt `"dns": ["8.8.8.8", "8.8.4.4"]` trong Docker Desktop → Docker Engine Settings và chạy `docker compose --profile full up -d --no-build`.
2. **Hết quota hoặc độ trễ cao từ Gemini API live:**
   - Chuyển nhanh `MOCK_AI=true` trong `.env` và chạy `docker compose --profile full up -d ai-service`.
   - Toàn bộ luồng Gateway, PostgreSQL 16, Redis 7 Streams và chấm bài thật bằng `cptbox` vẫn hoạt động 100% offline (chỉ riêng phản hồi từ `ai-service` trả fixture xác định và được thông báo minh bạch).
3. **Dự phòng Contract Mock độc lập (chỉ Swagger + Prism):**
   ```bash
   docker compose -f docker-compose.mock.yml up
   ```

---

## 6. Cấu trúc Thư mục Monorepo

```text
AlgoBloom/
├── contracts/
│   ├── openapi.yaml                                  # Hợp đồng REST API chuẩn OpenAPI 3.0.3 (default :8000)
│   └── redis-schemas.json                            # JSON Schema & payload mẫu cho 4 Redis Streams
├── docs/
│   ├── adr-summary.md                                # Quyết định kiến trúc & phân tích đánh đổi (ADR)
│   ├── project-brief.md                              # Mô tả bài toán, phạm vi MVP & luồng demo chính
│   ├── design.md                                     # Resource Model, ERD, SOA Topology & Sequence
│   ├── backlog-and-plan.md                           # Lộ trình Tuần 12-15, Risk Register & Ma trận công việc
│   ├── evidence/                                     # Bằng chứng thực thi từng tuần (API, SQL, logs)
│   └── presentation/                                 # Slide (.pptx) & Báo cáo tiến độ (.pdf)
├── services/
│   ├── gateway/                                      # Go Core Gateway + PostgreSQL 7-table migrations
│   ├── judge-worker/                                 # Go Redis Streams Workers (#9 verify, #10 judge) + dmoj/cptbox
│   └── ai-service/                                   # Python FastAPI AI Pedagogical Service + JSON Schemas
├── frontend/                                         # React 19 SPA + Monaco + Tree-sitter WASM + Formatter
├── scripts/
│   ├── verify-dev-stack.sh                           # Smoke test Compose core stack
│   ├── verify-cptbox-spike.sh                        # Kiểm chứng sandbox cptbox + Zero-DB audit
│   └── verify-full-mvp.sh                            # Kiểm chứng E2E 100% MVP toàn stack
├── tests/postman/                                    # Bộ kiểm thử Postman (W12 Mock & W13/W14 Gateway)
├── docker-compose.yml                                # Stack SOA đầy đủ 4 mạng cô lập
└── docker-compose.mock.yml                           # Stack dự phòng Swagger UI + Stoplight Prism
```

---

## 7. Quy ước Git Branching & Pull Request

- **Nhánh chính (`main`):** Được bảo vệ; bắt buộc mở PR và có ít nhất **1 thành viên khác review & approve** trước khi merge.
- **Đặt tên nhánh:** `<type>/<week>-<member>-<short-topic>` (ví dụ: `feat/w14-nam-judge-workers`, `feat/w14-khanh-gateway-hardening`).
- **Quy tắc vệ sinh:** Không commit `.env`, dữ liệu volume cục bộ, hay tệp cấu hình riêng.
