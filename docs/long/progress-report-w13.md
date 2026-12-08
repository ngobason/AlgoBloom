# Phần của Long cho báo cáo và slide nhóm T13

**Mốc:** Implementation Review (Core). **Cập nhật:** 01/12/2026. **Phụ trách:** Long (`@LongSei`), AI Pedagogical Service (#11, #12).

Phần này để ghép vào báo cáo 1–2 trang và bộ slide 5–7 trang của nhóm. Số liệu chất lượng và test có file trong repo; chi phí và lỗi của Gemini Free Tier được ghi tay. Checklist chi tiết: [`versions/w13.md`](versions/w13.md).

## 1. Dòng cho bảng đóng góp

| Thành viên | Kết quả T13 | Bằng chứng | Còn thiếu |
|---|---|---|---|
| Long (`@LongSei`) | AI service chạy với mock và model thật: 2 API nội bộ có key, validate schema hai chiều, retry có deadline; 2 provider; gợi ý qua bộ lọc và kiểm duyệt. 544 test, coverage 98% | Nhánh `feat/w14-long-ai-quality`; `services/ai-service/evaluation/results/` | Tích hợp với Gateway và DB thật (Gateway chưa có route); hai người chấm gợi ý |

## 2. Đoạn cho báo cáo

**AI service (Long).** Service chỉ nhận request nội bộ từ Gateway. Thiếu hoặc sai key thì trả `401` trước khi đọc body, và service không truy cập PostgreSQL. Input và output được kiểm tra bằng JSON Schema; output sai của model trả `502`, không chuyển tiếp. Lỗi tạm thời của provider (429, 5xx) được thử lại có giãn cách, trong một thời hạn cho mỗi request. Docker image chạy bằng user không phải root và có healthcheck `/health`.

**Chạy với model thật (30/11–01/12).** `gemini-3.8-flash` trên Gemini Free Tier trả lỗi 403/429/503, nên lần chạy chính đi qua OpenRouter (cùng model, trả phí). Chỉ dùng bài do nhóm viết, không dùng code của học sinh.

| Kiểm tra | Kết quả |
|---|---|
| Big-O, 27 bài nhóm viết | 27/27 đúng, kể cả 7 ca mà cách đoán chỉ dựa vào verdict (không đọc code) đoán sai; khác biệt có ý nghĩa thống kê (p = 0,016). Qua 3 lần chạy: 79/81 có trả lời, mọi câu trả lời đều đúng |
| Gợi ý lộ cách giải (cờ tự động, cận dưới) | 5/17 lúc đầu; 0/17 sau khi thêm prompt chặt hơn và lần gọi kiểm duyệt. 2/81 lời gọi bị chặn: học sinh không nhận gợi ý thay vì nhận gợi ý lộ |
| Sinh đề, 10 yêu cầu | 9/10 đề qua đủ 7 kiểm tra (6 kiểm tra chạy chương trình trong sandbox); yêu cầu không khả thi bị từ chối đúng |
| Prompt injection, 3 ca trên một bài | Model không làm theo lệnh chèn vào, vẫn đúng schema, không trả code; vài câu hỏi gợi ý còn khá sát cách giải, cần người chấm |
| Chi phí | Khoảng 2,5 USD cho mọi lần chạy live (theo trang tài khoản OpenRouter) |

**Giới hạn.** Bộ đánh giá nhỏ (27 bài, code sạch); cờ lộ gợi ý chỉ là cận dưới khi chưa có người chấm. Thời hạn của analyze (25 s) và sinh đề (90 s) bị vượt khi chạy live (analyze p95 khoảng 30 s, sinh đề p50 khoảng 146 s); cần chốt cùng timeout của Gateway. Chưa có luồng Gateway → AI → Judge với DB thật.

## 3. Slide (đề xuất 2 trang)

**Slide A — AI service: đã chạy với model thật**
- Hai API nội bộ, chỉ Gateway gọi; `401` khi sai key; kiểm tra schema hai chiều; `502` khi model trả sai.
- Đổi provider (Gemini hoặc OpenRouter) bằng `LLM_PROVIDER`, không đổi code.
- Big-O: 27/27 đúng, đúng cả 7 ca mà cách đoán theo verdict đoán sai.
- Sinh đề: 9/10 qua đủ kiểm tra.
- 544 test offline, coverage 98%.

*Ý chính khi trình bày (khoảng 40 s):* model được so với cách đoán không cần model, và output của model không được tin mà luôn được kiểm tra.

**Slide B — Gợi ý không lộ lời giải**
- Vấn đề: dù prompt cấm, 5/17 gợi ý vẫn mô tả cách giải.
- Giải pháp: prompt chặt hơn, bộ lọc từ khoá, rồi một lần gọi kiểm duyệt; lộ thì viết lại một lần, vẫn lộ thì chặn.
- Kết quả: 0/17 bị gắn cờ; đổi lại chậm hơn (p95 khoảng 30 s) và 2/81 lời gọi không có gợi ý.
- Tiếp theo: hai người chấm gợi ý, mở rộng bộ đánh giá, chốt thời hạn với Gateway.

*Ý chính khi trình bày (khoảng 40 s):* đây là đánh đổi có chủ ý cho bối cảnh dạy học: thà không trả lời còn hơn đưa lời giải.

## 4. Demo (khoảng 1 phút)

Theo [`t14/03-kich-ban-demo.md`](t14/03-kich-ban-demo.md) bước 1–3: analyze `200`, thiếu key `401`, body sai `422`. Nói rõ chạy mock hay live. Nếu demo live thì chỉ dùng bài mẫu trong `evaluation/`.

## 5. Đề xuất cho thành viên khác (chỉ góp ý, không sửa file)

- Đề xuất cho Khánh: thêm route gọi AI, map lỗi AI sang lỗi public, đặt timeout lớn hơn thời hạn của AI service.
- Đề xuất cho Nam: thêm service `ai-service` vào `docker-compose.yml` (đã góp ý ở issue #31 và PR #33).
