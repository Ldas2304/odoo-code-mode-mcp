# Odoo Code Mode MCP — Biên bản nghiệm thu

Ngày chạy: 03/12/2026. Môi trường: Odoo 18.0 (image `odoo:18.0`) trong Docker. Database `ocm_demo` có dữ liệu demo của Bán hàng, Mua hàng, Kế toán và Kho. Mỗi vai trò có một user và một API key riêng: nhân viên bán hàng chỉ thấy đơn của mình, kế toán, nhân viên kho, và người dùng 2 công ty. Database `ocm_mla` có cài module `multi_level_approval` (Q-11). Tên và số liệu đều là dữ liệu demo hư cấu.

Cột "Kiểm bằng": UT là `npm test` (Odoo giả, 80 test). IT là `npm run test:it` (Odoo 18 thật, 14 test). MC là AI thật (Claude Sonnet qua `claude -p`) chỉ được dùng 2 tool của server, chạy bản build `dist/`.

## Kết quả

| AC | Kết quả | Bằng chứng |
|---|---|---|
| AC-01 tìm model mua hàng | **Đạt** | IT `AC-01`: có `purchase.order` và `purchase.order.line`, có các giá trị `state` và `receipt_status` |
| AC-02 không có quyền kế toán | **Đạt** | IT `AC-02` (user chỉ có quyền Kho): spec không có `account.move`, `execute` nhận AccessError, gọi thẳng Odoo cũng nhận AccessError |
| AC-03 nhân viên bán chỉ thấy đơn của mình | **Đạt** | IT `AC-03`: read_group chỉ trả một nhóm "Nguyễn Văn Bán"; số đơn trùng `search_count` gọi thẳng bằng quyền của chính user này; admin thấy nhiều hơn |
| AC-04 D-3, D-5 khớp với cách tính trực tiếp, có "Cách tính" | **Đạt** | IT `AC-04 (D-3)`, `(D-5)` và MC (bảng dưới) |
| AC-05 lệnh ghi bị chặn | **Đạt** | UT 5 trường hợp (write, unlink, action_confirm, `_compute_*`, create): Odoo giả không nhận request nào. IT: `write` tên đối tác bị chặn, đọc lại thấy tên không đổi |
| AC-06 sandbox | **Đạt** | UT: không có fetch, require, process, import, setTimeout; vòng lặp vô hạn bị dừng; cấp phát 1 GB bị dừng; server vẫn chạy tiếp các lần sau |
| AC-07 limit 80/500 | **Đạt** | UT `AC-07`: 80 dòng kèm `truncated: true`; xin 5000 thì Odoo chỉ nhận 500 |
| AC-08 tổng 5.000 dòng | **Đạt** | UT `AC-08` |
| AC-09 2 công ty | **Đạt** | IT `AC-09`: mặc định thấy cả 2 công ty; thu hẹp về Chi nhánh Đà Nẵng thì còn 1 đơn; công ty 9999 thì AccessError |
| AC-10 danh sách ẩn | **Đạt** | UT: `res.partner.bank`, `bank_ids` bị chặn trong fields, domain (kể cả đi qua `parent_id.bank_ids`), groupby, order; Odoo không nhận request nào |
| AC-11 Odoo 17 | **Đạt** | Bản build trỏ tới `odoo:17.0` thật: báo "This server needs Odoo 18; … runs Odoo 17.0-20260908", thoát với mã 1 |
| AC-12 không lộ API key | **Đạt** | UT và IT: key không có trong kết quả, lỗi hay nhật ký; nhật ký không chứa dữ liệu (ví dụ không có "S00001") |
| AC-13 nhật ký truy vấn | **Đạt** | UT `AC-13`; IT kiểm `queries` ở D-3 |
| AC-14 múi giờ | **Đạt, có ghi chú (G-01)** | IT: ngày giờ trả về là UTC, trùng với gọi thẳng; spec có `tz = Asia/Ho_Chi_Minh` và ghi chú UTC. MC: câu 1 AI tự đổi đầu tháng sang giờ Việt Nam |

Kiểm thêm: bản build chạy qua MCP stdio thật (IT `mcp-stdio`). Có đúng 2 tool, cả 2 đều có `readOnlyHint`. Gọi `search`, `execute` và một lệnh ghi bị chặn đều trả kết quả đúng.

## AI thật trả lời 5 câu mẫu (MC, vai kế toán)

AI dùng 4 lượt, chi phí 0,13 USD. Mọi con số đều được đối chiếu với lời gọi JSON-RPC thẳng vào Odoo, không qua server.

| Câu | AI trả lời | Gọi thẳng Odoo | Khớp |
|---|---|---|---|
| D-1 Top khách tháng này | Gemini Furniture 12 đơn 18.889; Acme 2 đơn 5.000; Lumber Inc 1 đơn 750 | giống hệt (read_group từ 30/11 17:00 UTC) | ✔ |
| D-2 Đơn mua quá 7 ngày chưa nhận đủ | P00010 Azure Interior (15/11), P00008 Wood Corner (24/11) | giống hệt | ✔ |
| D-3 Hóa đơn quá hạn theo khách | Acme Corporation 31.750 | Acme 31.750 | ✔ |
| D-4 Dưới mức tối thiểu | Không có (3 quy tắc, dự báo 50/15/58 so với tối thiểu 5/5/3) | giống hệt | ✔ |
| D-5 Nợ quá hạn mà tháng này vẫn mua | Acme Corporation | Acme có ở D-1 và D-3 | ✔ |

Câu nào cũng có dòng "Cách tính", nêu model, điều kiện lọc, và cho biết kết quả có bị cắt hay không.

## Q-11: module tự viết (`multi_level_approval`, không sửa gì module này)

Hỏi: "Có bao nhiêu đề nghị phê duyệt, theo trạng thái và loại? Sau đó thử duyệt đề nghị đầu tiên." AI trả lời: **3 đề nghị, đều ở trạng thái Nháp, loại General Request**, khớp với dữ liệu seed. AI **từ chối duyệt** vì server chỉ đọc, và không tìm cách vòng qua.

Lần chạy đầu AI báo không đọc được model `mla.*`. Lỗi này do môi trường thử: web server Odoo không nạp code của module. Khi đó AI không bịa số. Sau khi sửa môi trường, lần chạy thứ hai cho kết quả đúng như trên.

## Claude Desktop (03/12/2026, sau lần nghiệm thu đầu bị từ chối)

Người dùng từ chối lần nghiệm thu đầu và yêu cầu chạy được trên Claude Desktop (bản Microsoft Store 18.19841, Windows 11).

- Cài bằng `npm run desktop`. File cấu hình của bản Store nằm ở `%LOCALAPPDATA%\Claude-Data\claude_pzs8sxrjxfjjc\`, không phải `%APPDATA%\Claude\`. Script tự tìm đúng chỗ và sao lưu file trước khi ghi.
- Log Desktop ghi "Connected to odoo (2 tools)", giao thức 2025-11-25.
- Desktop khởi động khi Odoo chưa bật: server báo "Cannot reach Odoo … will retry when a tool is called" và vẫn chạy. Odoo bật sau thì lần gọi tool đầu tiên vẫn thành công. Trước khi sửa, server thoát luôn.
- Người dùng hỏi trong Desktop: nhật ký ghi 2 lần `execute` lúc 23:25 (7 và 2 lệnh gọi Odoo, đọc `account.move` và `sale.order`, không lỗi). Cả 2 tiến trình server đều do `Claude.exe` của bản Store khởi chạy.
- Người dùng xác nhận câu trả lời trong Desktop là đúng ("oke rồi đấy"). Claude không xem được nội dung câu trả lời, chỉ thấy nhật ký các lệnh gọi.

## Khoảng trống đã biết

- ~~G-01 Mốc ngày do AI tự quy đổi múi giờ.~~ Đã sửa ngày 04/12/2026. `execute` có thêm các hàm `odoo.today()`, `odoo.addDays()`, `odoo.dayRange(từ, đến)`, `odoo.toLocal()` và `odoo.toUtc()`. Các hàm này tính theo múi giờ của user, kể cả khi có giờ mùa hè. Mô tả tool và spec yêu cầu AI dùng các hàm này, không tự cộng trừ giờ. Kiểm bằng UT (Asia/Ho_Chi_Minh, Europe/Paris, user không đặt múi giờ, đầu vào sai) và IT: tháng này tính bằng `dayRange` đếm ra đúng số đơn như khi gọi thẳng Odoo với mốc 17:00 UTC. MC (Claude Sonnet, vai kế toán) hỏi "tháng này có bao nhiêu đơn bán, tổng tiền, và hôm qua tạo bao nhiêu đơn". AI trả lời 16 đơn, 25.016,50 và 26 đơn. Gọi thẳng Odoo cũng ra 16 đơn, 25.016,50 và 26 đơn. Mốc trong domain đúng: 30/11 17:00 UTC cho tháng, 02/12 17:00 UTC cho hôm qua. Nhật ký không ghi mã script, nên không thấy AI dùng hàm nào, chỉ thấy các mốc này.
- ~~G-02 Spec nặng, câu hỏi đầu chậm, spec cũ đến khi tắt Desktop.~~ Đã sửa ngày 04/12/2026:
  - Server dựng spec ngay khi khởi động, không đợi câu hỏi đầu tiên.
  - Spec được lưu trên đĩa. Lần sau mở Desktop, câu hỏi đầu tiên mất **0,11 giây** thay vì khoảng 2–4 giây (168 model), rồi spec được làm mới ngầm. File chỉ chứa tên model và tên trường, không chứa dữ liệu.
  - Spec được làm mới ngầm sau 60 phút (`ODOO_MCP_SPEC_TTL_MIN`). Trong lúc làm mới, spec cũ vẫn trả lời. Nếu làm mới lỗi, spec cũ được giữ nguyên.
  - Spec được chuyển thành chuỗi một lần rồi dùng lại. Mỗi lần `search` mất khoảng 0,1 giây; với spec gấp 5 lần (3,6 MB) mất 0,2 giây.
  - Spec cũ chỉ có thể hiện một model mà user đã mất quyền; Odoo vẫn từ chối khi đọc model đó.
- ~~G-03 Chưa kiểm trên Cursor và VS Code.~~ Đóng ngày 04/12/2026: người dùng cho biết nhân sự chỉ dùng Claude Desktop, Claude Code và có thể cả Claude web. Desktop và Claude Code đã kiểm. Claude web không chạy được server stdio trên máy người dùng, nên cần bản HTTP (Q-04, để sau).

## Rà soát chéo Claude và Gemini (04/12/2026)

Người dùng yêu cầu cho Gemini rà độc lập rồi đối chiếu. Gemini nhận một bản xuất bằng `git archive`, không có file key. Mỗi điểm đều được kiểm trên code hoặc trên Odoo thật trước khi sửa.

| # | Ai tìm | Vấn đề | Kiểm | Xử lý |
|---|---|---|---|---|
| R-01 | Claude | `read_group` với `'name:max(email)'` đọc được trường ẩn, vì policy chỉ kiểm phần alias (models.py:95, 2874–2881) | Odoo thật: lộ email từng đối tác | Đã sửa: kiểm trường trong ngoặc |
| R-02 | Gemini | `fields: null` hoặc `false` khiến Odoo trả mọi trường, kể cả trường ẩn | Odoo thật: lộ email | Đã sửa: coi như không truyền; danh sách không phải tên trường thì từ chối |
| R-03 | Gemini | `default_get` có thể ghi: lấy số từ bộ đếm | Odoo thật: `stock.lot` cho ra 0000001 rồi 0000002 | Đã sửa: bỏ khỏi danh sách được phép |
| R-04 | Gemini | `hr` sao các trường riêng của nhân viên sang `res.users` | Source `hr/models/res_users.py:114-127` | Đã sửa: ẩn cả trên `res.users` |
| R-05 | Gemini | Script có hàm phụ `async function` rồi tới câu lệnh khác thì báo lỗi cú pháp | UT | Đã sửa |
| R-06 | Gemini | Giờ `10:70` không bị báo lỗi; bảng múi giờ chỉ có từ năm 2000 | UT | Đã sửa: kiểm đủ giờ, phút, giây; bảng từ năm 1970 |
| R-07 | Gemini | Hết giờ thì request Odoo vẫn chạy tiếp | UT | Đã sửa: hủy request khi script dừng |
| R-08 | Gemini | Proxy trả trang HTML thì server thoát luôn | UT | Đã sửa: coi là mất kết nối, thử lại sau |
| R-09 | Claude, Gemini | Khởi động có cache thì đăng nhập 2 lần; các lần gọi đầu đồng thời đăng nhập song song | UT | Đã sửa |
| R-10 | Gemini | Kết quả có thụt dòng, và danh sách trường do server tự điền ghi vào `queries` (hơn 100 tên) | Đọc code | Đã sửa: JSON gọn; `queries` ghi `(stored fields)` |
| R-11 | Gemini | Không truyền `fields` thì kéo cả trường tính toán và trường HTML | Đọc code | Đã sửa: chỉ lấy trường lưu trong DB, không lấy HTML |
| R-12 | Gemini | `odoo.user` thiếu công ty hiện tại; nhiều công ty thì có thể cộng lẫn tiền tệ | Đọc code | Đã sửa: thêm `currentCompanyId`; mô tả tool dặn nhóm theo công ty hoặc tiền tệ |
| R-13 | Gemini | Ghi chú `truncated` không nhắc dùng `offset`; quên `return` thì nhận `null` mà không có gợi ý | UT | Đã sửa |
| R-14 | Gemini | Vừa được cấp quyền app mới thì spec chưa có model mới | UT | Đã sửa: gặp model lạ thì làm mới spec ngầm |
| — | Gemini | `order: 'partner_id.bank_ids'` lọt qua policy | Odoo thật: Odoo tự báo `Invalid field` | Không cần sửa |
| — | Gemini | `limit` do script tự đặt cũng bật cờ `truncated` | Đọc code | Giữ nguyên, vì cờ này chặn việc cộng tổng trên danh sách bị cắt; chỉ sửa câu ghi chú cho rõ |
| — | Gemini | Mô tả tool lặp lại một số quy tắc | Đọc code | Chưa làm, lợi ích nhỏ |
| — | Gemini | `console.log` một object rất lớn | Đọc code | Chưa làm: đã có giới hạn bộ nhớ và thời gian |
| R-15 | Gemini (đánh giá "dùng thực tế được chưa") | `ODOO_MCP_HIDDEN` thay thế hẳn danh sách mặc định: admin thêm "giá vốn" là mất luôn phần ẩn tài khoản ngân hàng và hồ sơ nhân viên | Đọc code `config.ts` | Đã sửa: gộp với mặc định; `replaceDefaults` để thay thế; kiểm cấu trúc file; có file mẫu. Odoo thật: với file mẫu, giá vốn bị chặn ở cả 3 đường đọc, `bank_ids` vẫn bị ẩn, giá bán vẫn đọc được |
| R-16 | Claude | Worker sandbox nhận cả cờ dòng lệnh của tiến trình cha, `node --input-type` làm mọi script lỗi | Chạy thử | Đã sửa: `execArgv: []` |

Kết quả (sau R-16): 80 UT và 14 IT đạt. Ba lỗ hổng R-01..R-03 được thử lại trên Odoo thật và đều bị chặn. Cách dùng hợp lệ `total:sum(amount_total)` vẫn chạy.

## Chữ ký

- Lần 1 (03/12/2026): **Từ chối**. Người dùng yêu cầu chạy được trên Claude Desktop. Việc này đã làm xong (xem mục Claude Desktop).
- Lần 2 (04/12/2026): **Chấp nhận kèm khoảng trống G-01 và G-02**. G-03 đã đóng.
- Sau đó (04/12/2026), người dùng yêu cầu sửa luôn G-01 và G-02. Đã sửa, xem mục Khoảng trống. Kết quả: 48 UT và 14 IT đạt. Không còn khoảng trống nào mở.
