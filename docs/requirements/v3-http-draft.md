# v3: bản HTTP dùng chung — bản nháp để hỏi (chưa ký)

Ngày soạn: 05/12/2026. Trạng thái: **nháp**, chỉ có các câu hỏi và phương án Claude đề xuất. Chưa phải requirements: theo odoo-ba, cần người dùng trả lời và ký trước khi code.

## Mục tiêu (theo lộ trình đã chốt)

Nhân sự dùng trợ lý từ **Claude web** (và vẫn dùng được Claude Desktop, Claude Code) mà không cần cài Node hay server trên máy từng người. Bản stdio hiện tại giữ nguyên: lõi (`core.ts`) đã tách khỏi transport từ v1.

## Câu hỏi cần trả lời

| # | Câu hỏi | Phương án | Claude đề xuất |
|---|---|---|---|
| H-01 | Người dùng đăng nhập bằng gì? | a) OAuth: server làm "cổng đăng nhập", người dùng đăng nhập Odoo một lần rồi server giữ key của họ (mã hóa) · b) Mỗi người tự dán API key Odoo vào phần cấu hình connector · c) Một key dùng chung | **a**. Claude web thêm connector từ xa qua OAuth; b không có ô nhập key trên Claude web; c phá BR-03 (mỗi người chỉ thấy theo quyền của mình) |
| H-02 | Server chạy ở đâu? | a) Máy chủ công ty, sau reverse proxy có HTTPS · b) Cloud (VPS, Cloudflare…) | **a**, cùng mạng với Odoo; chỉ mở HTTPS ra ngoài nếu cần Claude web (Claude web gọi từ hạ tầng Anthropic nên server phải có URL công khai) |
| H-03 | Ghi có xác nhận trên HTTP | a) Giữ elicitation; client nào không hỗ trợ thì chỉ đọc (như BR-20) · b) Tắt ghi trên bản HTTP | **a**. Cần thử Claude web có hiện hộp elicitation không (giống Q-14 với Desktop) |
| H-04 | Nhật ký | a) Một file nhật ký trên server cho mọi người (lộ trình bước 4) · b) Thêm trang xem nhật ký cho quản trị | **a** trước, b để sau |
| H-05 | Giới hạn dùng chung | Mỗi người tối đa N lần `execute`/phút, toàn server tối đa M sandbox chạy cùng lúc | N = 20, M = 4 (mỗi sandbox tới 128 MB) |
| H-06 | Phạm vi Odoo | Một Odoo (một database) cho mỗi server, hay nhiều | Một; muốn nhiều thì chạy nhiều server |
| H-07 | Thu hồi | Người nghỉ việc / mất máy | Thu hồi key trong Odoo là đủ (server gọi Odoo bằng key đó nên lập tức hết quyền); thêm lệnh xóa key đã lưu trên server |

## Rủi ro cần thử sớm (trước khi ký)

1. Claude web có thêm được connector tự host qua OAuth với tài khoản của người dùng không (gói nào cho phép).
2. Claude web có hỗ trợ elicitation không (quyết định H-03).
3. Server giữ key Odoo của nhiều người: chỗ lưu, mã hóa, ai đọc được — cần người dùng chấp nhận mô hình này.

## Kết quả thử luồng (06/12/2026)

Người dùng chọn: bản HTTP làm cho riêng mình trước (portfolio), sau mới tính dùng chung (câu 4c); đưa ra internet bằng Cloudflare Tunnel (câu 5a).

- `scripts/elicitation-probe.mjs --http <cổng>`: probe chạy Streamable HTTP có phiên. Thử trên Windows (máy Ubuntu không truy cập được hôm đó), mở ra internet bằng đường hầm tạm `trycloudflare.com`.
- **Claude web: chưa thử được.** Tài khoản Claude của công ty không thêm được connector tự dựng. Cần tài khoản cá nhân, hoặc quản trị tổ chức thêm giúp.
- **Claude Code qua URL công khai:** nối được, `tools/list` và `tools/call` chạy qua Cloudflare, client khai báo `elicitation: { form, url }`.
- **Lỗi tìm thấy:** yêu cầu hộp xác nhận bị treo khi đi qua Cloudflare, còn nối thẳng `127.0.0.1` thì chạy được. Nguyên nhân: `elicitInput` không có `relatedRequestId`, nên yêu cầu đi trên kênh SSE chung (GET), và kênh này bị proxy giữ lại. Đã sửa ở probe và ở server thật (`src/mcp.ts`): truyền `extra.requestId`, để hộp đi trên luồng trả lời của chính lệnh gọi công cụ. Thử lại qua Cloudflare: hộp tới client ngay.

## Quyết định và tiến độ (06/12/2026)

- Câu 4: **c**, làm cho riêng người dùng trước, sau mới mở cho công ty. Câu 12: **a**, người dùng sẽ dùng thật trên web và điện thoại.
- H-01: **a**, OAuth tự dựng. Đã phân tích 4 luồng (OAuth tự dựng / token cố định / Odoo làm nơi đăng nhập / Google hoặc Cloudflare Access): chỉ OAuth tự dựng vừa chạy được trên Claude web vừa giữ BR-03.
- H-02: tạm dùng đường hầm `trycloudflare.com` cho thông luồng; địa chỉ cố định (tên miền + named tunnel) để sau.
- Đã code (commit `fdb64cb`): `src/http.ts` (`odoo-code-mode-mcp-http`), `src/auth.ts`, 8 UT trọn luồng OAuth. Tổng 168 UT đạt.
- Chưa chạy thông luồng thật: hôm đó máy Windows ở mạng khác (hotspot điện thoại), không vào được Ubuntu. Người dùng sẽ cài Tailscale trên cả hai máy.
- Việc tiếp: chạy `odoo-code-mode-mcp-http` trên Ubuntu nối Odoo thử 18, mở đường hầm tạm, thêm connector trong Claude Code bằng URL, đi trọn luồng đăng nhập trong trình duyệt, thử đọc và ghi (hộp xác nhận); sau đó thử Claude web bằng tài khoản cá nhân. Rồi viết requirements v3 chính thức (BR/AC) để ký.

## Thông luồng thật và review bảo mật (07/12/2026)

- Ubuntu (vào qua Tailscale): `~/ocm-http/tunnel.sh` mở đường hầm tạm tới `127.0.0.1:8787`, `~/ocm-http/server.sh` chạy `dist/http.js` nối Odoo thử 18 (`ocm_demo`, allowlist `writes.example.json`, audit `~/ocm-http/audit.jsonl`). Claude Code thêm connector `odoo-http` bằng URL công khai.
- Người dùng đăng nhập OAuth bằng `sales_own` trong trình duyệt. Đọc CRM đúng quyền (chỉ thấy cơ hội của mình). Ghi: chuyển "OCM Lắp đặt kho" Qualified → Proposition, hộp xác nhận hiện trong Claude Code, người dùng đồng ý; Odoo đổi stage, chatter ghi "confirmed by the user", audit có dòng `before-run` và dòng kết quả. `store.json` không chứa key dạng rõ.
- IT trên Ubuntu sau khi sửa `relatedRequestId`: 54 đạt, 2 bỏ qua (Odoo 18 và 20).
- Review bảo mật phần HTTP/OAuth (Codex, chỉ gửi bản sao `src/http.ts`, `src/auth.ts` và vài file liên quan; không gửi secret hay store). 4 phát hiện, đã đối chiếu với mã và SDK, sửa cả 4 theo lựa chọn của người dùng:

| # | Phát hiện | Sửa |
|---|---|---|
| S-01 | Lừa đăng nhập: kẻ xấu đăng ký client với địa chỉ chuyển hướng của họ, gửi link đăng nhập cho nạn nhân; nạn nhân nhập key trên trang thật, mã đi về kẻ xấu. Trang chỉ hiện `client_name` (do client tự đặt). | Chỉ chấp nhận `https://claude.ai` / `claude.com` `/api/mcp/auth_callback` và địa chỉ loopback (`allowedRedirect`), kiểm ở `/register` và cả ở `/authorize` (client lưu từ trước). Trang ghi rõ quyền được trao cho ai và cảnh báo nếu link do người khác gửi. Thêm `X-Frame-Options: DENY`, `frame-ancestors 'none'` chống nhúng trang. |
| S-02 | `/login` không giới hạn số lần thử (mỗi lần gọi Odoo). | Tối đa 10 lần sai mỗi 15 phút cho mỗi địa chỉ (`express-rate-limit`, lần đúng không tính). |
| S-03 | `/register` công khai làm store phình mãi. | Client không còn token nào bị xóa sau 1 ngày; tối đa `MAX_CLIENTS` = 200. SDK vốn đã giới hạn 20 lần đăng ký mỗi giờ mỗi địa chỉ. |
| S-04 | Phiên đang mở vẫn dùng key cũ sau khi đăng nhập lại; phiên bỏ dở không bao giờ dọn. | Phiên nhớ key lúc mở; key đổi thì phiên đóng (404, client mở phiên mới). Phiên không có yêu cầu nào trong 30 phút bị đóng; core của người đã đăng xuất bị bỏ. |

UT: 172 đạt (thêm 4).

## Không đổi

Danh sách ẩn, allowlist ghi, sandbox, giới hạn script, spec: dùng lại nguyên từ v1/v2.
