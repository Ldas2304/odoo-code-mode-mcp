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

## Nghiệm thu bổ sung: Odoo 20 (04/12/2026)

Môi trường: Odoo 20.0 (image `odoo:20.0`, bản `20.0-20261203`) trong Docker ở cổng 8170 (`test/odoo20`). Database `ocm_demo` được tạo bằng `npm run seed:20` với `--with-demo`, cùng các app và user như bản 18. Mỗi user có một key chỉ đọc (`ro_…`). Riêng kế toán có thêm một key đọc-ghi để thử AC-17. Odoo 20 riêng của người dùng (`odoo20`, cổng 10020) không bị động tới.

| AC | Kết quả | Bằng chứng |
|---|---|---|
| AC-11 Odoo 17 và 19 | **Đạt** | UT: không khởi động, báo "needs Odoo 18 or 20" |
| AC-15 Các AC chạy được bằng IT, nay chạy trên Odoo 20 | **Đạt** | Cùng bộ IT chạy trên cả hai bản. Khác biệt duy nhất là test AC-01: bản 20 không còn trạng thái `done` của đơn mua. Server không gọi `/jsonrpc` lần nào: UT kiểm rằng mọi request đều đi qua `/json/2` |
| AC-16 `readGroup` kiểu 18 trên Odoo 20 | **Đạt** | UT: lời gọi được dịch sang `formatted_read_group` (đúng aggregates, `order`, tên đặt, trường không ghi hàm tổng), kết quả có đủ khóa như Odoo 18. IT: nhóm theo khách và tháng, `lazy: false`, số đơn và tổng tiền mỗi nhóm khớp với cộng tay từ các dòng của `__domain` |
| AC-17 Key chỉ đọc | **Đạt** | IT: key đọc-ghi thật chạy được; bật `requireReadOnlyKey` thì bị từ chối khi khởi động. Admin dùng key chỉ đọc ghi thẳng vào `res.partner` thì Odoo trả `ReadOnlySqlTransaction`. UT: key định dạng cũ vẫn được nhận; key của người khác (khác `ODOO_LOGIN`) bị từ chối; sai key thì có thông báo rõ và không in key ra |
| AC-18 AI thật, Odoo 20 | **Đạt** | Bảng dưới |
| AC-19 Lương, hợp đồng, nhân viên | **Đạt** | IT trên cả hai bản, dùng quyền admin: spec không có `hr.version` hay `hr.contract`, không có `wage`, `private_email`, tài khoản ngân hàng, `birthday`, nhưng vẫn có `job_id`. Đọc `wage` (qua `readGroup` có tên đặt hay qua domain) và đếm `hr.version` đều nhận `HiddenError` |

AI thật (Claude Sonnet qua `claude -p`, vai kế toán) trên Odoo 20 dùng 4 lượt, chi phí 0,12 USD và 7 lần gọi Odoo. Mọi số liệu được đối chiếu bằng cách gọi thẳng Odoo 20, không qua sandbox:

| Câu | AI trả lời | Gọi thẳng Odoo 20 | Khớp |
|---|---|---|---|
| D-1 Top khách tháng này | Gemini Furniture 12 đơn 18.889; Acme 2 đơn 5.750; Lumber Inc 1 đơn 862,5 | giống hệt; mốc tháng 30/11 17:00 UTC | ✔ |
| D-2 Đơn mua quá 7 ngày chưa nhận đủ | P00010 Azure Interior 2.880,75; P00008 Wood Corner 7.435,33 | giống hệt | ✔ |
| D-3 Hóa đơn quá hạn theo khách | Acme 106.662,5 (3 hóa đơn); OpenWood 4.799 (3 hóa đơn) | giống hệt | ✔ |
| D-4 Dưới mức tối thiểu | Flipover, Office Chair, Desk Organizer (tồn thực tế 0) | giống hệt khi so **tồn thực tế** `qty_available`. Màn hình bổ sung hàng của Odoo dùng tồn dự báo và sẽ ra Desk Organizer cùng Acoustic Bloc Screens. AI đã ghi rõ cách tính | ✔ (cách hiểu khác, có nói rõ) |
| D-5 Nợ quá hạn mà tháng này vẫn mua | Acme Corporation | Acme có ở D-1 và D-3 | ✔ |
| Hôm qua tạo bao nhiêu đơn | 0 (theo `create_date`, ngày 03/12 giờ địa phương) | 0: database được tạo hôm nay | ✔ |

Số liệu khác với bản 18 vì dữ liệu demo của Odoo 20 khác.

### Lỗi phát hiện thêm khi làm Odoo 20 (đã sửa)

| # | Vấn đề | Kiểm | Xử lý |
|---|---|---|---|
| R-17 | `odoo.read(...)` và `odoo.call(model, 'read', ...)` hỏng trên **Odoo 18** với `IndexError`. Server truyền `ids` theo tên, nhưng Odoo 18 cần `ids` là tham số vị trí (`odoo/api.py:525`). Odoo giả trong UT nhận cả hai cách nên không bắt được | Odoo 18 thật | `OdooClient.call` đặt `ids` đúng chỗ cho từng bản. Odoo giả nay báo lỗi như Odoo thật. Có UT và IT cho `read` trên cả hai bản |
| R-18 | Danh sách ẩn mặc định chưa có một số trường riêng của nhân viên: giới tính, hôn nhân, con cái, tuổi, mã PIN, ảnh giấy tờ, ngày nghỉ việc. Trên bản 20 còn thiếu cả lương và hợp đồng, vì chúng nằm trên `hr.version` | `fields_get` của admin trên Odoo 20 | Bổ sung cho cả hai bản; ẩn cả model `hr.version` và `hr.employee.departure` |
| R-19 | `hidden.example.json` còn để lộ giá vốn qua `stock.quant.value`, `product.product.avg_cost`/`total_value`/`value_svl` và `stock.move.price_unit`/`value`, ở cả bản 18. Bản 20 không còn `stock.valuation.layer` | `fields_get` trên cả hai bản | Bổ sung các trường này. IT kiểm 4 đường đọc trên cả hai bản; giá bán vẫn đọc được |

Kết quả: **95 UT** và **37 IT** đạt (18 IT trên mỗi bản, cộng 1 IT chỉ dành cho Odoo 20; 1 test bị bỏ qua là AC-17 trên Odoo 18).

## Nghiệm thu v2: ghi có xác nhận (05/12/2026)

Phạm vi: mục 12 của requirements (BR-15..BR-25, AC-20..AC-33). Môi trường thử nằm trên máy Ubuntu `ubuntu-das`, không dùng Docker trên Windows:

- Odoo 18 thử (cổng 8169), database `ocm_demo`, và database `ocm_mla` có cài module `multi_level_approval` (dựng bằng `npm run seed:mla`);
- Odoo 20 thử (cổng 8170), database `ocm_demo`;
- Claude Code trên Windows nối tới Odoo thử qua đường hầm SSH (`scripts/ssh-tunnel.mjs`), server `odoo-test-ubuntu`, user `mla_approver`, allowlist theo `writes.example.json`.

Cột "Kiểm bằng": UT là `npm test` (Odoo giả, client giả có và không có elicitation), **155 test đạt** (160 sau rà soát lần 2). IT là `npm run test:it` trên Ubuntu (commit `f883da5`), **48 test đạt, 2 bỏ qua** (AC-17 và AC-31 chỉ áp dụng cho Odoo 20 nên bỏ qua trên Odoo 18). MC là người dùng bấm hộp xác nhận thật trong Claude Code.

| AC | Kết quả | Bằng chứng |
|---|---|---|
| AC-20 Không khai allowlist; khai `unlink`/`_compute_x` | **Đạt** | UT: không có `ODOO_MCP_WRITES` thì `odoo.write`/`odoo.action` bị chặn như v1, không hộp nào hiện; file khai `unlink` hoặc method bắt đầu bằng `_` thì server không khởi động |
| AC-21 Duyệt 2, từ chối 1 trong một hộp | **Đạt** | UT; IT Odoo 18 (`ocm_mla`): một hộp 3 dòng, lý do đã sửa tới Odoo, chatter đứng tên người duyệt. MC (bảng dưới) |
| AC-22 Từ chối trong hộp | **Đạt** | UT, IT: không phiếu nào đổi; kết quả dặn AI không tự gửi lại. MC: `claude -p` (không có người) tự hủy hộp, không ghi gì, AI báo đúng là người dùng chưa đồng ý |
| AC-23 Duyệt phiếu không phải lượt mình | **Đạt** | UT, IT Odoo 18: hộp vẫn hiện, Odoo từ chối, phiếu không đổi, các lệnh sau trong lô không chạy. IT trên cả 18 và 20: allowlist cho ghi `res.partner` nhưng user không có quyền thì Odoo báo `AccessError` (BR-03) |
| AC-24 Chuyển stage cơ hội CRM | **Đạt** | UT: hộp hiện tên stage cũ → mới, đồng ý thì ghi. IT trên Odoo 18 và 20 (bổ sung sau khi cài CRM, Q-16): nhân viên kinh doanh `sales_own` chuyển "OCM Lắp đặt kho" sang stage kế tiếp bằng allowlist mẫu; hộp hiện "stage cũ → stage mới" bằng tên, stage đổi trong Odoo, chatter có ghi chú. Thêm IT `action_set_lost` với lý do thua có sẵn: hộp hiện tên lý do, cơ hội chuyển sang thua |
| AC-25 Ghi trường ngoài allowlist | **Đạt** | UT: bị chặn trong sandbox, Odoo giả không nhận request nào |
| AC-26 21 thay đổi | **Đạt** | UT: dừng, không hộp nào hiện, lỗi bảo chia nhỏ |
| AC-27 Client không có elicitation | **Đạt** | UT: lệnh ghi báo `writes.status: unsupported`, lệnh đọc vẫn chạy. Trên thực tế: Claude Desktop không có elicitation (Q-14), nên dùng Desktop chỉ đọc được |
| AC-28 Hộp mở quá 10 phút | **Đạt** | UT: không lệnh nào chạy; thời gian chờ không tính vào giới hạn của script |
| AC-29 Nhật ký | **Đạt** | UT, IT Odoo 18: có model, thao tác, id, lựa chọn, kết quả; không có giá trị trường, lý do hay API key |
| AC-30 `spec.writes` | **Đạt** | UT: liệt kê đúng allowlist và giới hạn 20; model database không có thì không hiện |
| AC-31 Odoo 20, key chỉ đọc | **Đạt** | UT; IT Odoo 20: ghi tắt, spec ghi lý do, đọc vẫn chạy. Cùng `ODOO_MCP_REQUIRE_RO_KEY=1` thì không khởi động (UT) |
| AC-32 Giới hạn mới | **Đạt** | UT: 200 lần gọi chạy, lần 201 dừng; 9.000 dòng chạy, quá 10.000 dừng; mặc định 60 giây, 128 MB, 200 lần gọi, 10.000 dòng |
| AC-33 Chuyển stage công việc dự án | **Đạt** | IT trên Odoo 18 và 20: nhân viên dự án `project_user` chuyển công việc "OCM Lắp máy chủ" từ "Cần làm" sang stage kế tiếp; hộp hiện tên stage cũ → mới, stage đổi trong Odoo |

Ngoài các AC: IT trên cả Odoo 18 và 20 ghi `client_order_ref` của một đơn bán bằng user kế toán. Thay đổi được ghi, chatter có ghi chú "qua trợ lý AI" đứng tên kế toán (Q-15). Từ chối trong hộp thì đơn không đổi.

### MC: người dùng bấm hộp thật trong Claude Code (05/12/2026, 14:41)

Claude Code trên terminal Windows, server `odoo-test-ubuntu`, user `mla_approver`. Người dùng nhờ AI duyệt APR/2026/00064 (3,2 triệu) và 00065 (4,5 triệu), từ chối 00066 (45 triệu) kèm lý do.

| Bước | Kết quả |
|---|---|
| Hộp xác nhận | Hiện trong Claude Code, liệt kê từng phiếu kèm ô lý do điền sẵn |
| Người dùng đồng ý | 00064 và 00065 được duyệt; 00066 bị từ chối với đúng lý do |
| Chatter | Đứng tên người duyệt |

Cùng phiên, AI duyệt tổng cộng 27 phiếu, chia 2 lô 20 + 7 đúng giới hạn 20 thay đổi (BR-17). 24 phiếu dư là phiếu chờ do IT để lại trong `ocm_mla` (xem G-05).

### Rà soát lần 2 (05/12/2026, sau khi viết biên bản)

Gemini (model `xhigh`) hết hạn mức, nên một agent Claude mới, không biết các kết luận trước, rà độc lập toàn bộ PR #3 trên bản xuất sạch key. Agent không tìm thấy cách nào để ghi mà không qua hộp xác nhận, gọi ngoài allowlist hay làm lộ key. Agent nêu 10 điểm nhỏ hơn. Claude kiểm từng điểm trên code và sửa cả 10 (commit `ea39ff9`):

| # | Vấn đề | Xử lý |
|---|---|---|
| R-20 | Hộp làm tròn số còn 3 chữ số thập phân: ghi `0.0004` mà hộp hiện "0" | Hiện đủ mọi chữ số |
| R-21 | Ký tự điều khiển C1, ký tự đảo chiều chữ (bidi), ký tự không độ rộng và dấu `"` trong giá trị có thể làm hộp hiện sai; 2.000 khoảng trắng đẩy phần đổi stage ra khỏi màn hình | Bỏ các ký tự đó, thoát dấu `"`, chuỗi khoảng trắng dài hiện thành `[N×␠]` |
| R-22 | Method mở wizard (trả về `ir.actions.act_window`) bị báo "xong" và vẫn đăng ghi chú chatter | Báo lỗi `NeedsOdooScreen`, không đăng ghi chú, dừng lô |
| R-23 | Ngày giờ trong hộp là UTC nhưng không ghi rõ | Thêm "(UTC)" |
| R-24 | Nhật ký chỉ ghi sau khi chạy xong; tiến trình chết giữa chừng thì Odoo đã đổi mà nhật ký không có dòng nào | Ghi một dòng `phase: before-run` ngay khi người dùng đồng ý |
| R-25 | Lệnh gọi sau khi đồng ý không có giới hạn thời gian | Giới hạn 60 giây mỗi lệnh; quá giờ thì báo không chắc đã ghi hay chưa, bảo kiểm tra trong Odoo |
| R-26 | Allowlist cho khai `update` (ghi trường không qua kiểm tra) và `web_save_multi` | Đưa vào danh sách cấm |
| R-27 | `ssh-tunnel.mjs` dùng lại bất kỳ chương trình nào đang nghe ở cổng cục bộ, có thể lộ API key | Chỉ dùng lại khi cổng trả lời như Odoo, nếu không thì dừng. Thử thật: cổng của chương trình khác → mã thoát 1; cổng đường hầm Odoo có sẵn → dùng lại |
| R-28 | Wrapper bị giết cứng thì ssh còn chạy và giữ cổng | Thêm tiến trình canh. Thử thật trên Windows: `taskkill /F` wrapper → ssh, server và tiến trình canh đều tắt trong 5 giây |
| R-29 | Máy không có `ssh` thì wrapper sập | Bắt lỗi; server vẫn khởi động và báo không kết nối được Odoo |

Sau khi sửa: **160 UT** và **48 IT** đạt (2 bỏ qua như trên). Test AC-29 kiểm thêm dòng nhật ký `before-run`.

### Khoảng trống v2

- ~~**G-04** AC-24 và AC-33 chưa chạy trên Odoo thật vì chưa cài CRM và Dự án.~~ Đóng ngày 05/12/2026: người dùng chọn cài trước khi ký. Seed cài thêm `crm`, `project`, user `project_user`, một cơ hội và một công việc thử. AC-24, AC-33 và `action_set_lost` đạt bằng IT trên cả hai bản. Sau khi cài CRM, kế toán sửa được liên hệ, nên test BR-03 chuyển sang thông tin công ty (chỉ quản trị hệ thống được sửa). Toàn bộ IT: **54 đạt, 2 bỏ qua**.
- ~~**G-05** IT để lại phiếu chờ duyệt trong `ocm_mla`, nên lần thử tay sau AI thấy nhiều phiếu hơn dự kiến.~~ Đã xử lý ngày 05/12/2026 (commit `152c1b0`): khi chạy xong, IT tự rút các phiếu nó tạo mà còn chờ về nháp. 12 phiếu cũ đã được rút. Chạy lại IT ghi: 11 đạt, sau đó `ocm_mla` không còn phiếu chờ nào. Lần thử tay sau cần tạo phiếu chờ mới.
- **G-06** Claude Desktop không có elicitation (Q-14): người dùng Desktop chỉ đọc; muốn duyệt hay chuyển stage thì dùng Claude Code. Đây là giới hạn của client, server đã xử lý đúng theo BR-20.

## Chữ ký

- Lần 1 (03/12/2026): **Từ chối**. Người dùng yêu cầu chạy được trên Claude Desktop. Việc này đã làm xong (xem mục Claude Desktop).
- Lần 2 (04/12/2026): **Chấp nhận kèm khoảng trống G-01 và G-02**. G-03 đã đóng.
- Sau đó (04/12/2026), người dùng yêu cầu sửa luôn G-01 và G-02. Đã sửa, xem mục Khoảng trống. Kết quả: 48 UT và 14 IT đạt. Không còn khoảng trống nào mở.
- Lần 3 (04/12/2026), bổ sung Odoo 20: **Chấp nhận** (người dùng ký ngày 05/12/2026), Q-12: người dùng chọn nhận cả key thường (bắt buộc key chỉ đọc khi bật `ODOO_MCP_REQUIRE_RO_KEY=1`). Q-13 (không hỗ trợ Odoo 19) đã được người dùng xác nhận.
- Lần 4 (05/12/2026), v2 ghi có xác nhận: **Chấp nhận** (người dùng ký ngày 06/12/2026). Trước khi ký, người dùng chọn cài CRM và Dự án để chạy AC-24, AC-33 trên Odoo thật (đạt, G-04 đóng), và chấp nhận IT thay cho MC ở AC-24 vì hộp xác nhận đã được bấm thật ở AC-21. Còn G-06 (Claude Desktop không có elicitation) là giới hạn của client.
