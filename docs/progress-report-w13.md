# Báo cáo Tiến độ Tuần 13 (Implementation Review) — AlgoBloom

- **Dự án:** AlgoBloom — AI-Augmented Online Judge (Kiến trúc SOA — Gateway Orchestration)
- **Repository:** `https://github.com/thep1ckaxe91/AlgoBloom` (Nhánh `main`, baseline commit `f6af94e`)
- **Ngày cập nhật:** 01/12/2026 | **Nhóm thực hiện:** Nam, Khánh, Long, Sơn | **Tiến độ MVP:** ~65% (Backend + DB + Redis + AI Service + SPA đã chạy thật)

---

## 1. Tiếp thu Góp ý từ Tuần 12 (Feedback Addressed)

- **Góp ý thuyết trình từ Giảng viên:** Bộ slide Tuần 13 (`AlgoBloom_W13_Slide.pptx`) được thiết kế đúng **7 slide `.pptx` chỉnh sửa được**, tối giản văn bản, ưu tiên sơ đồ trực quan (Delta T12→T13, kiến trúc & ranh giới mạng, pipeline 4 lớp chống spam AI, sơ đồ luồng live demo) để giảng viên nắm trạng thái trong vài giây.
- **Đồng bộ OpenAPI & Kiến trúc triển khai:** Cập nhật `contracts/openapi.yaml` chuyển server mặc định từ Prism Mock (`:4010`) sang Go Core Gateway (`:8000`), bổ sung `POST /api/v1/auth/logout`, khóa lưu Refresh Token trên Redis Key-Value + `GETDEL` rotation (giữ nguyên **7 bảng `public`** trên PostgreSQL), chốt AI Service bằng Python FastAPI kèm hợp đồng nội bộ `services/ai-service/openapi.yaml`.

---

## 2. Công việc đã hoàn thành & Bằng chứng Thực thi (Completed Work & Evidence)

| Thành viên | Vai trò | Công việc hoàn thành ở Tuần 13 | Bằng chứng kiểm chứng (PR / Commit / Test / DB) |
| :--- | :--- | :--- | :--- |
| **Khánh** (`@namnkahn1607`) | Core Gateway, Auth & PostgreSQL | - **Auth & RBAC (#5):** JWT Access/Refresh, Redis `GETDEL` rotation + thu hồi cả family khi replay, `/auth/logout`, RBAC `TEACHER`/`STUDENT`, migrations khóa `pg_advisory_lock` + bcrypt seed.<br>- **Catalog & Weakness (#6):** `GET /tags`, `GET /problems` (lọc AND nhiều tag), weak `ETag`/`304` (ẩn trường bí mật), kiểm ownership trước `304`, `GET /students/{id}/weaknesses`.<br>- **Orchestrator (#7):** `202 Accepted` cho `POST /problems/generate` & `POST /submissions`, consumer `verify_results`/`judge_results`, Server Canonicalizer + `singleflight` + chặn `422` bài `CE` + `ai_cache`. | **PR #38**, **PR #39**, **PR #41** (Merged `53a8f1a`); `go vet` sạch, **23/23 Go unit tests PASS**; live E2E + `psql` xác nhận đúng **7 bảng** (`users=4`, `tags=8`, `problems=2`, `submissions=3`, `jobs=4`, `ai_cache=1`); `tests/postman/algobloom-w13-gateway.postman_collection.json`. |
| **Nam** (`@thep1ckaxe91`) | Tech Lead, Infra & Judge Sandbox | - **Dev Stack (#31):** `docker-compose.yml` tách 4 mạng cô lập (`public_net`, `db_net`, `broker_net`, `ai_net`), `.env.example`, script `scripts/verify-dev-stack.sh`.<br>- **Sandbox Spike (#8):** Kiểm chứng `dmoj/judge-small` + `cptbox` (`SYS_PTRACE`, volume `:rw`/`:ro`, **0 DB credentials/drivers**).<br>- Review, test-merge, kiểm chứng live E2E toàn stack & tổng hợp hồ sơ T13. | **PR #33** (Merged, đóng `#31`), **PR #37** (Merged `0d69b0e`, đóng `#8`); `scripts/verify-cptbox-spike.sh` PASS: C++ `AC` 4 batch, C++ `TLE` (Shocker ngắt), C++ `CE`, Python3 `AC`; `docs/evidence/w13/01..06`. |
| **Long** (`@LongSei`) | AI Pedagogical Service | - **Contract & Design Polish:** Đưa quyết định thiết kế T12 và `services/ai-service/openapi.yaml` (OpenAPI 3.1) vào `main`.<br>- **AI Service Core (#11):** Python FastAPI (`:8001`), xác thực `X-Internal-API-Key` (`401`), JSON Schema validation (`422`), `MOCK_AI=true` deterministic fixtures, exponential backoff + full jitter cho `429`/`503` + `Retry-After`, non-root `Dockerfile`. | **PR #36** (Merged `8c6cecb`), **PR #24** (Merged `f6af94e`, `#11`); **63/63 `pytest` PASS** (`0.34s`); tích hợp live HTTP thành công với Go Gateway (`generate-problem` → `trimming-the-garden`, `analyze-complexity` → `cached:false` rồi `cached:true`). |
| **Sơn** (`@ngobason`) | Client SPA & Presentation | - **Auth & Tag-Combiner Studio (#13):** React 19 SPA đăng nhập/JWT + chọn bộ tag & độ khó sinh đề.<br>- **Code Workspace (#14):** Monaco Editor + **Tree-sitter WASM Syntax Gate** (C++/Python) + Client Formatter (`clang-format`/`ruff` WASM) + Big-O Socratic Hint Drawer (chặn bài `CE`). | **PR #34** (Merged, đóng `#13`), **PR #35** (Merged, đóng `#14`); `eslint` 0 warnings, `vite build` PASS, **454/454 automated tests PASS** (`npm test` / `node --test`). |

*Minh bạch phạm vi kiểm chứng:* Backend Go Gateway, PostgreSQL 16 (7 bảng thật), Redis 7 Streams và Python FastAPI AI Service đều chạy thật và đã kiểm chứng E2E qua HTTP/SQL (`docs/evidence/w13/06-live-e2e-transcript.txt`). Riêng AI provider chạy ở chế độ **`MOCK_AI=true`** (được gắn nhãn rõ) và hai Redis Streams worker của `judge-worker` chưa nối vào vòng lặp nên kết quả `verify_results`/`judge_results` trong bài test E2E được bơm qua Redis CLI để xác nhận consumer Gateway.

---

## 3. Công việc chưa hoàn thành (Incomplete Items)

1. **Nam (`#9`, `#10` — Judge Redis Streams Workers):** Đã kiểm chứng xong lõi `cptbox` ở `#8`, chưa hoàn thiện 2 Go consumer đọc `verify_jobs` (`:rw`) và `judge_jobs` (`:ro`) để chấm tự động đầu-cuối trong Tuần 13 → chuyển sang ưu tiên số 1 đầu Tuần 14.
2. **Long (`#12` — Live AI Integration):** Đã chạy model thật trên nhánh `feat/w14-long-ai-quality` (đã push, **chưa merge vào `main`**): Gemini API (`gemini-3.8-flash`), chỉ dùng bài do nhóm viết. Kết quả: Big-O 27/27 đúng; cờ lộ gợi ý 5/17 → 0/17 sau khi thêm lần kiểm duyệt gợi ý; sinh đề 9/10 qua đủ 7 kiểm tra; 3 ca prompt injection đều đúng schema, không trả code (`services/ai-service/evaluation/results/`). Còn mở: merge vào `main`, hai người chấm gợi ý (cờ tự động chỉ là cận dưới).
3. **Khánh (`#7` follow-up — Discussion `#43`):** Đã chốt bổ sung `Jobs-as-Outbox` reconciler (`N=5–10` retries cho khoảng hở `COMMIT`→`XADD`) và điều chỉnh timeout/background goroutine cho live Gemini ở PR tiếp theo.

---

## 4. Khó khăn, Rủi ro & Vấn đề cần lưu ý (Blockers & Risks)

1. **Giới hạn trình biên dịch trong `dmoj/judge-small:latest` (Nam):** Image cơ sở dùng Debian 8 với `g++ 4.9.2` (hỗ trợ tối đa `-std=c++14`, không có C++17/20) và Python 3.4.2 → giải pháp Tuần 14: giữ cờ tương thích `CPP14` cho bài kiểm thử hoặc build thêm tầng `g++` mới hơn trong `services/judge-worker/Dockerfile`.
2. **Độ trễ thực tế khi gọi model thật (Long & Khánh):** Bộ đánh giá trên nhánh của Long (Gemini API, `gemini-3.8-flash`, một request mỗi lần) cho thấy `generate-problem` có p95 ~250s và `analyze` p95 ~30s, max ~46s, vượt timeout HTTP `30s` hiện tại của Gateway → Tuần 14 cần chuyển `GenerateProblem` sang goroutine nền ngay sau khi trả `202` và nâng timeout lên `60s`/`320s`.
3. **Chính sách dữ liệu Gemini API (Long, đã rà soát 30/11):** Không gửi code thật của học sinh khi chạy thử; các lần chạy live chỉ dùng bài do nhóm viết, không chứa thông tin cá nhân.

---

## 5. Kế hoạch Tuần 14 & Phân công Trách nhiệm (Week 14 Plan)

Mục tiêu Tuần 14: **Hoàn thiện MVP End-to-End 100%** (UI React → Go Gateway → PostgreSQL/Redis → Go Judge Workers + `cptbox` thật → Live Gemini AI).

| Thành viên | Issue / Phạm vi Tuần 14 | Công việc trọng tâm & Tiêu chí hoàn thành |
| :--- | :--- | :--- |
| **Nam** | `#9`, `#10` | Hoàn thiện 2 Go Redis Streams workers (`verify_jobs` `:rw` & `judge_jobs` `:ro`) bọc `cptbox`; chạy demo chấm thật bài `AC` `O(N log N)` và `TLE` `O(N^2)` 4 tầng tự động cập nhật DB. |
| **Long** | `#12` | Merge nhánh live AI vào `main` (client Gemini API, kiểm duyệt gợi ý, bộ đánh giá, 544 test); chốt deadline AI với timeout của Gateway; chạy E2E với model thật sau khi Gateway chuyển sinh đề sang chạy nền; hai người chấm gợi ý trong `hint-review.csv`. |
| **Khánh** | `#7` hardening (Discussion `#43`) | Bổ sung Jobs-as-Outbox `PENDING` reconciler (`N=5–10`), tách `GenerateProblem` chạy nền sau `202`, nâng AI timeout `60s`/`320s`, map `503` + `Retry-After` và thêm Redis cache invalidation cho `/weaknesses`. |
| **Sơn** | Integration & `#32` → W14 | Nối React SPA vào live Gateway `:8000` (CORS, JWT refresh rotation, polling `GET /jobs/{id}`, Big-O Hint Drawer live) và cập nhật bộ slide/báo cáo Review Tuần 14. |
