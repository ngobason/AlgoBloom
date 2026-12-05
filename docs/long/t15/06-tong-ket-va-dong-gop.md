# Tổng kết và đóng góp của Long — AI Pedagogical Service

Ngày: 01/12/2026. Ghi theo bằng chứng trong repo; mục nào chưa có bằng chứng ghi rõ "chưa".

## 1. Yêu cầu ban đầu so với kết quả

| Yêu cầu (đề xuất, T12) | Kết quả hiện tại | Bằng chứng |
|---|---|---|
| Service FastAPI nội bộ, chỉ Gateway gọi, bảo vệ bằng `X-Internal-API-Key` | Có | `app/security.py`, `tests/test_health_and_auth.py` |
| `generate-problem`: đề, 4 tầng test, generator nhận `N`/`seed`, lời giải C++ | Có. Live qua OpenRouter (`gemini-3.8-flash`): 9/10 đề qua đủ 7 kiểm tra (6 kiểm tra chạy chương trình trong sandbox), deadline 300 s; probe không khả thi bị từ chối đúng | `app/agents/problem_generator.py`, `evaluation/results/2026-11-30-google_gemini-3.8-flash-2/` |
| `analyze-complexity`: Big-O từ code và timings, gợi ý không lộ lời giải | Có. Live 27 ca × 3: Big-O đúng ở mọi câu trả lời; gợi ý qua bộ lọc regex và một lần gọi kiểm duyệt | `app/agents/complexity_analyzer.py`, `app/agents/guards.py`, `evaluation/results/2026-11-30-google_gemini-3.8-flash-3/` |
| JSON Schema cho input/output, validate trước khi trả | Có, kèm contract test với `openapi.yaml` | `schemas/`, `tests/test_contract.py` |
| Retry có backoff khi 429/503 | Có, mở rộng sang 5xx tạm thời, có deadline | `app/llm_client/retry.py`, `tests/test_retry.py` |
| `MOCK_AI=true` tất định, offline | Có; trùng example của Prism | `tests/test_mock_endpoints.py` |
| Gọi Gemini thật, lưu output thật | Có (30/11–01/12). Gemini trực tiếp với `gemini-2.5-flash` và `gemini-3.5-flash-lite`; `gemini-3.8-flash` qua OpenRouter vì Free Tier trả 403/429/503 | `evaluation/results/README.md` |
| Bằng chứng về chất lượng output AI | Có kết quả live (mục dưới). **Chưa** có hai người chấm gợi ý | `services/ai-service/evaluation/`, `evaluation/results/` |
| Tích hợp với Gateway, DB, Judge thật | **Chưa**: Gateway chưa gọi AI service | — |

Thêm ngoài yêu cầu ban đầu: giới hạn kích thước và `413`, từ chối `UNSATISFIABLE_REQUEST`, phân tách prompt chống injection, kiểm tra cấu hình trước khi khởi động, nhiều worker, load test, bộ đánh giá chất lượng, provider thứ hai OpenRouter (`LLM_PROVIDER`), lần gọi kiểm duyệt gợi ý (`HINT_REVIEW`) và các tài liệu T14/T15.

### Bộ đánh giá chất lượng

- **analyze-complexity:** 27 lời giải do nhóm viết cho 10 bài, Big-O đã biết. Thời gian đo trên Linux/g++ trong container, mỗi tier chạy 3 lần. Có 17 ca chậm hơn mục tiêu, 9 ca đúng mục tiêu, 1 ca nhanh hơn.
- **Mức nền không cần model:** "luôn trả O(N²)" đúng 10/27. Luật "chỉ nhìn verdict" (AC thì chép mục tiêu, TLE thì đoán theo tier TLE đầu tiên) đúng 20/27. Vì vậy model chỉ chứng tỏ được giá trị ở 7 ca mà luật này sai. Báo cáo có kiểm định McNemar cặp đôi so với luật.
- **generate-problem:** chương trình do model viết chỉ chạy trong sandbox, mỗi lần chạy một container riêng. Các kiểm tra gồm: giữ đúng giới hạn của giáo viên, generator chạy đủ 4 tier và tất định, reference khớp sample và chạy kịp giới hạn thời gian và bộ nhớ.
- **Gợi ý:** hai người chấm độc lập ba tiêu chí (lộ lời giải, chẩn đoán đúng, hữu ích 0–2), có tính độ đồng thuận (kappa).
- **Kết quả live (OpenRouter `google/gemini-3.8-flash`, 30/11–01/12):**
  - Big-O đúng 27/27 ở lần chạy đầu, kể cả 7/7 ca luật "chỉ nhìn verdict" sai (McNemar p = 0,016). Qua 3 lần chạy: 79/81 có trả lời, mọi câu trả lời đều đúng.
  - Gợi ý bị gắn cờ lộ lời giải: 5/17 trước, 0/17 sau khi có prompt chặt hơn và lần gọi kiểm duyệt (cận dưới, theo từ khoá). 2/81 lời gọi bị kiểm duyệt chặn, học sinh không nhận gợi ý thay vì nhận gợi ý lộ.
  - Prompt injection: 3 ca trên cùng một bài, model không làm theo lệnh chèn vào; vài câu hỏi gợi ý còn khá sát cách giải, cần người chấm (`evaluation/results/2026-12-01-prompt-injection/`).
  - Chi phí OpenRouter cho mọi lần chạy live: khoảng 2,5 USD (theo trang tài khoản OpenRouter, không có file trong repo).

## 2. Hạn chế còn lại

- Chưa có người chấm gợi ý: tỉ lệ lộ thật chưa biết, cờ tự động chỉ là cận dưới. Với 27 ca, 27/27 đúng chỉ cho cận dưới khoảng 87,5% (Wilson 95%); muốn chứng minh tỉ lệ đúng khoảng 99% cần khoảng 300 ca.
- Bộ đánh giá nhỏ, khoảng tin cậy rộng (±18 điểm trên 27 ca, khoảng ±30 điểm trên nhóm 7 ca), code mẫu sạch và tên bài quen thuộc, nên kết quả chỉ nói về "code chuẩn do nhóm viết", không thay được dữ liệu thật.
- Bộ lọc gợi ý dựa trên regex: có thể chặn nhầm hoặc bỏ sót cách diễn đạt khác.
- Đề sinh ra chỉ được kiểm tra hình thức ở AI service; đúng hay sai phụ thuộc bước kiểm chứng ở Judge (của Nam). Nếu lời giải mẫu sai, generator và reference có thể "tự khớp" với nhau (rủi ro R1 trong `t12/01-thiet-ke-ai.md`).
- Số đo tải chỉ có với mock, client chạy cùng máy. Độ trễ live (một request mỗi lần): analyze có kiểm duyệt p95 khoảng 30 s, chậm nhất 46 s, vượt deadline cũ 25 s ở 11/81 lời gọi; generate p50 146 s, vượt deadline cũ 90 s. Deadline mới 45 s và 300 s (1/81 lời gọi analyze vượt); timeout Gateway 60 s và 320 s (#45).
- Commit `fe7bd70` (commit kế hoạch T13, đã push) ghi email cá nhân thay vì email noreply của GitHub; các commit khác dùng noreply.
- Không được gửi code thật của học sinh qua Gemini Free Tier (điều khoản cho phép Google dùng nội dung đó); demo live phải dùng bài mẫu hoặc bản trả phí.

## 3. Đóng góp

### Pull request và issue

| Mục | Trạng thái |
|---|---|
| PR #23: thiết kế AI và tài liệu T12 | Đã merge |
| PR #22, #24, #25, #26: báo cáo nháp và kế hoạch T13–T15 | Mở (draft) |
| Issue #11 (khung service), #12 (Gemini) | Đang làm; #11 đủ DoD trên nhánh, chờ review |
| Nhánh `docs/w12-long-polish` | Đã push, chưa mở PR |
| Nhánh `feat/w13-long-ai-service` | Đã push (cập nhật PR #24) |
| Nhánh `feat/w14-long-ai-quality` | Đã push (01/12), chưa mở PR. PR #25 (draft) hiện trỏ nhánh kế hoạch `feat/w14-long-ai-integration`; cần chọn: cập nhật PR #25 hay mở PR mới cho nhánh này |

### Review và phối hợp với thành viên khác

- Review PR #33 của Nam (docker-compose): chạy thử script kiểm tra, tìm ra lỗi quyền file làm Postgres khởi tạo 0 bảng và Swagger trả 403 với spec, script xoá volume dev; gửi diff sửa đã chạy pass (comment dạng review trên PR #33).
- Comment trên issue #7 (Khánh): bảng mã lỗi AI và cách Gateway xử lý, không trả `details` ra public, timeout, đề xuất sửa ví dụ `/analyze` trong hợp đồng public.
- Comment trên issue #31 (Nam): thông số image `ai-service` và snippet compose.

### Commit

Từ `main` đến đầu nhánh `feat/w14-long-ai-quality`: hơn 100 commit nhỏ, tất cả đứng tên LongSei (một commit `fe7bd70` dùng email cá nhân, xem mục 2). Xem bằng `git log --oneline main..feat/w14-long-ai-quality`.

## 4. Bài học

- Chạy thử thật (Docker, script của Nam) tìm ra lỗi mà test đơn vị không thấy: quyền file trên ổ ExFAT, secret trong thông báo lỗi cấu hình, worker khởi động lại vô hạn.
- Review độc lập nhiều vòng (tính đúng đắn, bảo mật, test và tài liệu) vẫn tìm ra lỗi ở vòng cuối: JSON lồng quá sâu, Unicode lỗi.
- Đo hiệu năng phải lặp lại và xen kẽ: một thay đổi tưởng là cải tiến (cache schema) không tạo khác biệt đo được.
- Output của LLM phải được coi là dữ liệu không tin cậy: validate bằng schema, lọc, và giới hạn độ dài trước khi chuyển cho hệ thống khác.
- Đánh giá AI cần mức nền: bộ dữ liệu đầu tiên có thể "giải" mà không đọc code (chỉ nhìn verdict đã đúng 87%). Phải thêm ca khó, báo cáo mức nền theo từng nhóm, và kiểm định cặp đôi thì con số mới có nghĩa.
- Prompt cấm lộ lời giải là chưa đủ: với model thật, 5/17 gợi ý vẫn mô tả cách giải. Cần thêm một lớp kiểm tra độc lập và đo lại trước/sau, chấp nhận chậm hơn và đôi khi không trả lời.
- Code do model viết phải chạy cách ly thật. Review bảo mật tìm ra chương trình có thể giả mạo kết quả, xả output làm treo máy, giấu bộ nhớ và ghi file khổng lồ lên máy chủ; đã sửa và có test.
