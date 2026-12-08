# Phần của Long cho báo cáo và slide nhóm T14

**Mốc:** Technical Evaluation, giai đoạn 1. **Cập nhật:** 06/12/2026. **Phụ trách:** Long (`@LongSei`), AI Pedagogical Service (#11, #12).

Phần này để ghép vào báo cáo 1–2 trang và bộ slide 7–10 trang của nhóm (#46). Checklist chi tiết: [`versions/w14.md`](versions/w14.md). Test report: [`t14/02-test-report.md`](t14/02-test-report.md).

## 1. Dòng cho bảng đóng góp

| Thành viên | Kết quả T14 | Bằng chứng | Còn thiếu |
|---|---|---|---|
| Long (`@LongSei`) | AI service gọi model thật vào `main` (PR #48): 2 provider, kiểm duyệt gợi ý, bộ đánh giá live. Chốt deadline với Gateway (45 s / 300 s). 544 test, coverage 98% | PR #48; `services/ai-service/evaluation/results/`; Discussion #43 | E2E toàn stack với live AI (chờ #45, #47); chấm gợi ý 2 người (#49) |

## 2. Đoạn cho báo cáo

**Đã làm.** Phần gọi model thật của AI service được gom vào một PR (#48, đóng #11 và #12), chỉ đổi thư mục của AI service và tài liệu của Long. Mặc định vẫn chạy mock, nên merge không phụ thuộc phần khác. Deadline của AI được chốt theo số đo live: analyze 45 s, sinh đề 300 s; Gateway đặt timeout 60 s và 320 s (#45) để luôn lớn hơn. Mã lỗi khi sinh đề thất bại đã gửi Khánh để ghi vào job (`422`, `502`, `503`, `504`).

**Kết quả với model thật** (`gemini-3.8-flash`, 30/11–01/12, chỉ dùng bài nhóm viết):

| Kiểm tra | Kết quả |
|---|---|
| Big-O, 27 bài | 27/27 đúng; cách đoán theo verdict (không đọc code) chỉ đúng 20/27 (p = 0,016). Qua 3 lần chạy có kiểm duyệt: 79/81 có trả lời, tất cả đúng |
| Gợi ý lộ cách giải (cờ tự động) | 5/17 → 0/17 sau khi thêm lần gọi kiểm duyệt |
| Sinh đề, 10 yêu cầu | 9/10 qua đủ 7 kiểm tra trong sandbox; 1 output sai bị trả `502`, không giả thành công; yêu cầu không khả thi bị từ chối |
| Prompt injection, 3 ca | Không làm theo lệnh chèn, vẫn đúng schema |
| Thời gian | Analyze p95 khoảng 30 s (1/81 lời gọi vượt 45 s); sinh đề p95 khoảng 250 s |

**Kiểm thử.** `uv run pytest -q --cov=app`: 544 passed, 0 failed, 0 skipped, coverage 98% (gồm 41 contract test so với `openapi.yaml`). 14 lỗi tìm ra và đã sửa, phần lớn nhờ review và chạy Docker; lỗi đáng kể nhất: gợi ý của model thật mô tả luôn cách giải, đã sửa bằng lần gọi kiểm duyệt.

**E2E chạy thử ở máy (06/12).** Gộp `main` + #47 + #48 trên nhánh tạm, compose `--profile full`, `MOCK_AI=true`; 7 container đều healthy.
- Gateway → AI sinh đề: `200`, Gateway tạo job và đẩy sang Judge.
- Judge không chạy được trên Mac Apple Silicon: image `dmoj/judge-small` là amd64, chạy qua Rosetta thì cptbox tự kiểm thất bại (`Self-testing CPP14: Failed`), nên mọi bài là `IE`. Không phải lỗi code; bước Judge cần máy x86.
- Vì vậy kết quả chấm được giả lập trong Postgres (TLE, 4 tầng), phần còn lại chạy thật: bài chưa chấm xong → `422`; analyze → `200` có Big-O và câu hỏi gợi mở; học sinh khác → `403`; cùng code thêm comment → `cached: true`, AI chỉ nhận 1 lời gọi; AI tắt → Gateway `500` không lộ chi tiết, AI bật lại → `200`.

**Chưa xong.** E2E toàn stack có Judge thật trên máy x86, với AI live và mock (cần #45 và #47 vào `main`); hai người chấm gợi ý (#49, cần người chấm B).

**Cần hỗ trợ.** Review PR #48; 1 người chấm B cho #49 (khoảng 45–60 phút); chạy E2E có Judge trên máy x86 (máy Long là Apple Silicon).

**Kế hoạch T15.** E2E live và mock có transcript; chấm gợi ý và `review.json`; đo tải với model thật trong giới hạn chi phí; hoàn thiện security review, runbook, quickstart và báo cáo cuối (`docs/long/t15/`).

## 3. Slide (đề xuất 2 trang)

**Slide A — AI service: pattern và kết quả**
- Đổi provider bằng cấu hình, không đổi code (Adapter/Strategy).
- Output của model luôn được kiểm tra: JSON Schema, luật nghiệp vụ, bộ lọc; sai → `502`.
- Retry có giãn cách trong một deadline: 45 s analyze, 300 s sinh đề.
- Big-O 27/27 so với 20/27 của cách đoán theo verdict. Sinh đề 9/10.

*Ý chính khi trình bày (khoảng 40 s):* model không được tin, mọi output đều qua kiểm tra; deadline lấy từ số đo, không đoán.

**Slide B — Kiểm thử và lỗi đã sửa**
- 544 test offline, coverage 98%, 41 contract test với `openapi.yaml`.
- Lỗi đã sửa tiêu biểu: gợi ý lộ cách giải (5/17 → 0/17), code học sinh chèn lệnh vào prompt, lỗi cấu hình in ra key, JSON lồng quá sâu gây `500`.
- Đánh đổi: kiểm duyệt làm chậm hơn và 2/81 lời gọi không có gợi ý; thà không trả lời còn hơn đưa lời giải.

*Ý chính khi trình bày (khoảng 40 s):* lỗi được tìm bằng test, review và chạy thật, mỗi lỗi có test giữ lại.

## 4. Demo (khoảng 1 phút)

Trong luồng demo nhóm: học sinh nộp bài `O(N^2)` bị TLE → bấm gợi ý → AI trả Big-O và câu hỏi gợi mở, không có code. Nộp lại cùng bài (thêm comment) → `cached: true`, không gọi model. Mặc định `MOCK_AI=true`; nếu có mạng thì chạy thêm một request live với bài mẫu trong `evaluation/` (mất 10–30 s). Kịch bản riêng của AI service: [`t14/03-kich-ban-demo.md`](t14/03-kich-ban-demo.md).

## 5. Nếu bị hỏi

- *Có train hay fine-tune không?* Không. Chất lượng đến từ prompt, schema, bộ lọc, lần gọi kiểm duyệt và vòng đánh giá có số đo.
- *Lần chạy live đi qua đâu?* Cùng model `gemini-3.8-flash`; Gemini Free Tier trả 403/429/503 hôm 30/11 nên các lần chạy 3.8 đi qua OpenRouter (trả phí, khoảng 2,5 USD). Repo ghi rõ ở `evaluation/results/README.md`.
- *27 bài có đủ không?* Không đủ để khẳng định tỉ lệ cao: 27/27 chỉ cho cận dưới khoảng 87,5% (Wilson 95%). Kết quả dùng để so với baseline, không để quảng cáo độ chính xác.
- *Vì sao analyze đồng bộ mà vẫn 45 s?* Có kiểm duyệt gợi ý thì mỗi lần analyze là 2–4 lần gọi model; Gateway có `ai_cache` nên bài nộp trùng không gọi lại.
