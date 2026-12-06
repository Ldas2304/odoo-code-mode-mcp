# Odoo Code Mode MCP — Yêu cầu

Trạng thái: v1 (chỉ đọc) **đã ký duyệt ngày 03/12/2026** (người dùng: "oke nhé, làm tất cho tôi", chấp nhận mọi phương án đề xuất còn mở). **v2 (ghi có xác nhận, mục 12) đã ký ngày 05/12/2026** (người dùng: "ừm oke rồi đấy. có chỉnh sửa sau"; Q-16 vẫn hoãn).
Phiên bản Odoo: **18.0**, và **20.0** từ ngày 04/12/2026 (mục 11). Dự án độc lập, không cần module riêng nào trong Odoo. Dữ liệu demo: dữ liệu demo có sẵn của các app chuẩn (Bán hàng, Kế toán, Kho, Mua hàng).
Màn hình: `odoo-code-mode-mcp-mockup.html` (sinh từ `odoo-code-mode-mcp-mockup.json`, ký cùng tài liệu này).

## 1. Bối cảnh

Người dùng Odoo hay cần những câu hỏi mà không màn hình sẵn có nào trả lời, ví dụ "khách nào nợ quá hạn trên 30 ngày mà tháng này vẫn mua", hay "đơn mua nào đã xác nhận quá 7 ngày mà chưa nhận hàng". Muốn có câu trả lời thì phải tự lọc, xuất Excel rồi ghép, hoặc nhờ dev.

Dự án này là một **trợ lý tra cứu chỉ đọc**: AI dùng mô hình Code Mode (bài của Cloudflare) với 2 tool. Tool `search` để tìm model và trường cần dùng. Tool `execute` để chạy một đoạn JS ngắn trong sandbox, đoạn JS này đọc Odoo bằng quyền của người dùng rồi tính ra kết quả. Odoo có hàng trăm model, và câu hỏi thì không biết trước, nên Code Mode hợp hơn cách mỗi thao tác một tool.

Bằng chứng đã kiểm ngày 03/12/2026:
- `@cloudflare/codemode` 0.5.6 không chạy trên Node thường, vì import `cloudflare:workers`. Dự án chỉ lấy thiết kế, không lấy code.
- godoo-dev/godoo-mcp-server (LGPL-3) đã có `code_execute` trên QuickJS, thiên về thao tác và ghi. Dự án này khác ở 3 điểm: chỉ đọc, theo mô hình search/execute, và cho thấy cách tính ra từng con số. Không chép code của godoo.

## 2. Vai trò

| Vai trò | Làm gì | Ghi chú |
|---|---|---|
| Người dùng | Hỏi AI bằng ngôn ngữ thường và kiểm cách tính | Dùng API key Odoo của chính mình |
| AI client | Gọi `search` / `execute` | Claude Code, Cursor, VS Code, Claude Desktop |
| Quản trị | Cài server, cấp quyền Odoo, cấu hình danh sách ẩn (nếu dùng) | Có thể là chính người dùng |
| Odoo 18 / 20 | Kiểm quyền như khi dùng giao diện web | Không dùng sudo |

## 3. Phạm vi

Trong phạm vi:
- MCP server viết bằng TypeScript trên Node 24, chạy qua stdio trên máy người dùng (Q-01, Q-04).
- Tool `search`: AI viết JS để lọc spec của Odoo (model, trường, giá trị lựa chọn, quan hệ).
- Tool `execute`: JS chạy trong sandbox QuickJS WASM (Q-02), chỉ được gọi các method đọc: qua JSON-RPC `/jsonrpc` với Odoo 18, qua JSON-2 `/json/2` với Odoo 20 (BR-13).
- Kết quả nào cũng kèm danh sách các truy vấn đã chạy, để người dùng kiểm cách tính.
- Bộ câu hỏi mẫu dùng làm demo và kiểm thử.

Ngoài phạm vi (v1):
- **Mọi thao tác ghi**: tạo, sửa, xóa, xác nhận, duyệt, gửi. Từ v2, ghi được mở có kiểm soát (mục 12).
- Sửa hay phụ thuộc module riêng nào trong Odoo.
- Transport HTTP và chạy chung cho nhiều người dùng.
- Odoo 17 và 19.
- Vẽ biểu đồ hay xuất file. AI trả lời bằng văn bản và bảng.
- Phát hành lên npm. Để sau.
- Module cài trong Odoo. Có thể thêm sau, ở dạng module không bắt buộc chỉ để trả spec chi tiết hơn.

## 4. Quy trình

### 4.1 Khởi động
1. Server đọc biến môi trường `ODOO_URL`, `ODOO_DB`, `ODOO_LOGIN`, `ODOO_API_KEY`.
2. Server đọc phiên bản (`GET /json/version`, hoặc `common.version` với Odoo 18). Nếu không phải 18.x hay 20.x thì dừng và báo lý do (BR-04). Với Odoo 20, key đọc-ghi chỉ bị từ chối khi bật `ODOO_MCP_REQUIRE_RO_KEY=1` (BR-14).
3. Server đăng nhập để lấy uid, rồi đọc ngôn ngữ, múi giờ và các công ty được phép của người dùng (BR-09). Sai key thì dừng, nhưng không in key ra.

### 4.2 Một câu hỏi điển hình
1. Người dùng hỏi: "Đơn mua nào đã xác nhận quá 7 ngày mà chưa nhận hàng, theo nhà cung cấp?"
2. AI gọi `search` với `spec.models.filter(m => /purchase/.test(m.model))` → biết có `purchase.order`, các trường `state`, `date_approve`, `receipt_status`, `partner_id` và các giá trị lựa chọn.
3. AI gọi `execute` với một script dùng `odoo.searchRead` / `odoo.readGroup` để tính.
4. Server trả về: giá trị cuối của script, các dòng `console.log`, và **nhật ký truy vấn** (model, method, domain, các trường, số dòng nhận về) (BR-07).
5. AI trả lời bằng bảng, kèm dòng "Cách tính" ghi rõ model và điều kiện lọc, để người dùng tự mở Odoo đối chiếu.

## 5. Ma trận method

| Nhóm | Method | Quy tắc |
|---|---|---|
| Được phép | `search`, `search_read`, `search_count`, `read`, `read_group`, `fields_get`, `name_search` (`default_get` bị bỏ ngày 04/12/2026, xem mục 10) | BR-05 |
| Bị chặn | mọi method khác, kể cả `create`, `write`, `unlink`, `action_*`, `button_*` và method bắt đầu bằng `_` | BR-05 |

## 6. Bộ câu hỏi mẫu (demo và kiểm thử)

| # | Câu hỏi | Model chính | Đối chiếu với |
|---|---|---|---|
| D-1 | Top 5 khách hàng theo doanh số tháng này | `sale.order` | Báo cáo Bán hàng (pivot) |
| D-2 | Đơn mua nào đã xác nhận quá 7 ngày mà chưa nhận hàng? | `purchase.order` | Danh sách Đơn mua có lọc |
| D-3 | Hóa đơn bán nào quá hạn, nhóm theo khách, tổng còn nợ | `account.move` | Báo cáo tuổi nợ phải thu |
| D-4 | Sản phẩm nào tồn kho dưới mức tối thiểu? | `stock.quant`, `stock.warehouse.orderpoint` | Màn hình bổ sung hàng |
| D-5 | Khách nào nợ quá hạn mà tháng này vẫn có đơn bán? | `account.move`, `sale.order` | Hai màn hình trên, ghép tay |

D-5 là câu không có màn hình sẵn nào trả lời: đây là lý do làm trợ lý.

## 7. Quy tắc nghiệp vụ

- **BR-01** Tool `search` nhận một đoạn JS và chạy nó với biến `spec`. Spec chỉ gồm các model mà người dùng có quyền đọc, lấy bằng `ir.model.get_available_models()` (xem `docs/context-brief.md`; user thường không đọc được `ir.model`). Với mỗi model, spec có tên kỹ thuật, tên hiển thị, các trường (tên, kiểu, nhãn, trợ giúp, quan hệ, các giá trị lựa chọn, có lưu trong DB hay không). Spec được lưu đệm trong phiên. Kết quả quá **50 KB** thì bị cắt và có ghi chú là đã cắt.
- **BR-02** Tool `execute` chạy JS trong QuickJS WASM. Script chỉ có `odoo`, `console` và các hàm JS chuẩn, không có mạng, file, `process` hay `require`. Giới hạn mặc định, chỉnh được bằng biến môi trường:
  - **30 giây** thời gian chạy;
  - **64 MB** bộ nhớ;
  - **100** lần gọi RPC cho mỗi lần chạy;
  - **50 KB** kết quả trả về.

  Vượt giới hạn nào thì dừng script và báo rõ giới hạn đó.
- **BR-03** Mọi lệnh gọi chạy bằng uid và API key của người dùng, nên Odoo kiểm quyền và record rule như khi dùng giao diện web. Server không dùng sudo. API key không bao giờ xuất hiện trong kết quả tool, nhật ký hay thông báo lỗi.
- **BR-04** Server chỉ chạy với Odoo 18.x và 20.x. Phiên bản khác thì không khởi động và báo phiên bản đã đọc được.
- **BR-05** Chỉ các method trong mục 5 được gửi tới Odoo. Method khác bị chặn ngay trong sandbox, không gửi đi, và lỗi nói rõ method nào bị chặn vì server chỉ đọc.
- **BR-06** `search_read` / `read_group` không truyền `limit` thì server tự thêm **80**, và không cho quá **500** dòng mỗi lần gọi. Tổng số dòng đọc trong một lần chạy không quá **5.000**. Khi bị cắt, kết quả có cờ `truncated` để AI biết số liệu chưa đủ và phải dùng `read_group` hoặc `search_count`.
- **BR-07** Kết quả `execute` nào cũng kèm nhật ký truy vấn: với mỗi lần gọi có model, method, domain, các trường, `groupby`, số dòng nhận về và cờ `truncated`. Mô tả của tool dặn AI phải kèm "Cách tính" (model và điều kiện lọc bằng lời) khi đưa ra con số.
- **BR-08** Lỗi từ Odoo (AccessError, UserError, ValidationError, MissingError) được trả vào script dưới dạng exception có loại lỗi và nội dung, để script bắt được hoặc AI báo lại cho người dùng. Traceback phía server không được trả ra.
- **BR-09** Lệnh gọi nào cũng mang context của người dùng: `lang`, `tz` và `allowed_company_ids` (mặc định là mọi công ty người dùng được phép). Script chỉ được thu hẹp danh sách công ty, không được thêm công ty ngoài quyền. Ngày giờ trả về giữ nguyên UTC như Odoo, và spec có ghi chú múi giờ để AI đổi khi hiển thị.
- **BR-10** Quản trị có thể khai **danh sách ẩn** gồm model hoặc trường, ví dụ `hr.contract.wage` hay `res.partner.bank`. Những thứ trong danh sách không hiện trong spec, và bị chặn khi đọc kể cả khi người dùng có quyền trong Odoo. Mặc định danh sách rỗng (Q-07).
- **BR-11** Mỗi lần chạy `execute` được ghi thêm một dòng JSON vào nhật ký trên máy, gồm: thời điểm, số lần gọi, model đã đọc, số dòng, thời gian chạy, lỗi nếu có. Nhật ký không chứa API key, domain có giá trị cụ thể, hay dữ liệu đọc được (Q-09).
- **BR-12** Các câu D-1 đến D-5 ở mục 6 trả lời đúng khi so với màn hình Odoo tương ứng, với cùng người dùng và cùng dữ liệu demo.
- **BR-13** Script dùng **một API cho cả hai phiên bản**, theo tên tham số và dạng kết quả của Odoo 18. Server tự đổi cho Odoo 20:
  - gọi qua JSON-2 (`/jsonrpc` của Odoo 20 đã ngừng hỗ trợ và ghi cảnh báo mỗi lần gọi);
  - `read_group` chạy bằng `formatted_read_group`. Kết quả có cùng các khóa như Odoo 18: giá trị nhóm, tổng theo tên trường hoặc tên đặt, `<nhóm>_count` hoặc `__count`, và `__domain`. Riêng `__range` và các nhóm rỗng của giai đoạn bị gập thì không có;
  - `name_search`: tham số `args` được đổi thành `domain`.

  Spec ghi phiên bản (`spec.odoo.version`). Danh sách ẩn và các giới hạn áp dụng như nhau ở cả hai phiên bản.
- **BR-14** Với Odoo 20, server nhận cả key thường và **API key chỉ đọc**, và khuyên dùng key chỉ đọc. Key này bắt đầu bằng `ro_` và được tạo bằng nút "Create Read-only API Key". Odoo chạy mọi lệnh của key này trên kết nối database chỉ đọc, nên dù server có lỗi thì cũng không ghi được gì. Quyền đọc theo phân quyền Odoo của user với cả hai loại key (BR-03). Công ty muốn bắt buộc key chỉ đọc thì đặt `ODOO_MCP_REQUIRE_RO_KEY=1`: key đọc-ghi khi đó bị từ chối lúc khởi động, kèm hướng dẫn tạo key chỉ đọc. Key tạo theo định dạng cũ (không có `ro_` hay `_oak`) không phân biệt được nên vẫn được nhận. Ngoài ra, server kiểm key có đúng là của `ODOO_LOGIN` không.

## 8. Kịch bản nghiệm thu

Cột "Kiểm bằng": UT là unit test (vitest, Odoo giả), IT là integration test với Odoo 18 và Odoo 20 trong Docker có dữ liệu demo (cùng bộ test chạy trên cả hai), MC là chạy thật trong Claude Code.

| AC | Vai trò | Given / When / Then | BR | Kiểm bằng |
|---|---|---|---|---|
| AC-01 | Người dùng | "Model nào về mua hàng?" → `search` trả về `purchase.order`, `purchase.order.line` cùng các trường và giá trị của `state` | 01 | IT |
| AC-02 | Nhân viên kho (không có quyền kế toán) | `search` không thấy `account.move`. `execute` đọc `account.move` thì nhận AccessError | 01, 03, 08 | IT |
| AC-03 | Nhân viên bán hàng (chỉ thấy đơn của mình) | D-1 → chỉ tính đơn của chính mình, trùng pivot khi người đó mở trên web | 03, 12 | IT, MC |
| AC-04 | Kế toán | D-3 và D-5 → con số trùng báo cáo tuổi nợ và danh sách ghép tay. Câu trả lời có dòng "Cách tính" | 07, 12 | IT, MC |
| AC-05 | Người dùng | Script gọi `write`, `unlink`, `button_confirm` hay `_compute_x` → bị chặn, Odoo không bị gọi (kiểm trên Odoo giả: không có request) | 05 | UT |
| AC-06 | Người dùng | Script dùng `fetch`, `require`, `process`, vòng lặp vô hạn, cấp phát 1 GB → bị chặn hoặc dừng vì vượt giới hạn, server vẫn chạy tiếp | 02 | UT |
| AC-07 | Người dùng | `search_read` không có limit trên model 1.000 bản ghi → nhận 80 dòng và `truncated: true`. Xin `limit: 5000` → bị hạ còn 500 | 06 | UT |
| AC-08 | Người dùng | Script đọc liên tục vượt 5.000 dòng → dừng, báo giới hạn tổng | 06 | UT |
| AC-09 | Người dùng 2 công ty | Không truyền công ty → thấy dữ liệu cả 2. Chỉ định công ty A → chỉ thấy A. Chỉ định công ty C (ngoài quyền) → lỗi | 09 | IT |
| AC-10 | Quản trị | Đưa `res.partner.bank` vào danh sách ẩn → spec không có, đọc thì bị chặn | 10 | UT, IT |
| AC-11 | Quản trị | Trỏ server tới Odoo 17 hoặc 19 → không khởi động, báo "cần Odoo 18 hoặc 20, đọc được 17.0" | 04 | UT |
| AC-12 | Quản trị | Sau khi chạy hết các AC: tìm chuỗi API key trong kết quả tool, nhật ký và lỗi → không thấy. Nhật ký không có dữ liệu đọc được | 03, 11 | UT, IT |
| AC-13 | Người dùng | Mọi kết quả `execute` có nhật ký truy vấn với đủ model, method, domain, số dòng | 07 | UT |
| AC-14 | Người dùng | D-2 (ngày giờ) → số ngày chờ tính theo múi giờ Asia/Ho_Chi_Minh của người dùng, không lệch 7 tiếng | 09, 12 | IT |
| AC-15 | Kế toán, Odoo 20 | Mọi AC chạy được bằng IT (AC-01..04, 09, 10, 12, 14) chạy lại trên Odoo 20 → cùng kết quả như Odoo 18; Odoo không ghi cảnh báo `/jsonrpc` | 04, 13 | IT |
| AC-16 | Kế toán, Odoo 20 | `readGroup` kiểu 18 (`fields`, `groupby`, `orderby`, `lazy`, tên đặt, trường không ghi hàm tổng) → cùng khóa kết quả như Odoo 18, số khớp với tổng tính từ từng dòng | 13 | UT, IT |
| AC-17 | Quản trị, Odoo 20 | Dùng key đọc-ghi → chạy bình thường. Bật `ODOO_MCP_REQUIRE_RO_KEY=1` mà dùng key đọc-ghi → không khởi động, báo cách tạo key chỉ đọc. Dùng key chỉ đọc và ghi thẳng vào Odoo (không qua server) → Odoo từ chối | 14 | UT, IT |
| AC-18 | Kế toán, Odoo 20 | D-1..D-5 và "hôm qua tạo bao nhiêu đơn" hỏi AI thật → số khớp khi gọi thẳng Odoo 20 | 12, 13 | MC |
| AC-19 | Quản trị (admin Odoo) | Lương, hợp đồng (`hr.contract` ở 18, `hr.version` ở 20), tài khoản ngân hàng và ngày sinh nhân viên không có trong spec và bị chặn khi đọc, trên cả hai phiên bản | 10 | IT |

## 9. Quyết định (đã chốt 03/12/2026)

- **Q-01** TypeScript tự viết, theo thiết kế cloudflare/mcp.
- **Q-02** Sandbox QuickJS WASM (`quickjs-emscripten`). Lý do chính: cài trên server Linux không cần trình biên dịch, và mỗi lần chạy có một máy ảo JS riêng, sẵn cho bản HTTP về sau.
- **Q-03, Q-06** Không còn cần (chỉ đọc).
- **Q-04** stdio cho v1, HTTP cho cả công ty để bản sau. Lõi tách khỏi transport.
- **Q-05** Tự viết, không chép code godoo.
- **Q-07** Danh sách ẩn mặc định gồm một bộ nhỏ trường nhạy cảm, quản trị bỏ ra được.
- **Q-08** Giữ các giới hạn mặc định ở BR-02 và BR-06.
- **Q-09** Nhật ký không ghi domain. Có biến môi trường bật ghi domain khi gỡ lỗi.
- **Q-10** Giấy phép MIT.
- **Q-11** Ở bước nghiệm thu cuối, chạy thử thêm trên database có module `multi_level_approval`, không sửa gì module đó.

## 10. Thay đổi

- 03/12/2026: bản nháp đầu tiên, có ghi qua allowlist và xác nhận.
- 03/12/2026: người dùng chốt mục tiêu là **trợ lý tra cứu**. Bỏ toàn bộ phần ghi (allowlist, elicitation, BR-06..08 cũ). Thêm minh bạch cách tính (BR-07), context công ty và múi giờ (BR-09), danh sách ẩn (BR-10), bộ câu hỏi mẫu (BR-12).
- 03/12/2026: tách khỏi module duyệt. Demo chỉ dùng app chuẩn của Odoo 18; bỏ BR-25 khỏi phạm vi.
- 03/12/2026: vòng 3 chốt Q-01 (TypeScript), Q-04 (stdio trước, HTTP sau), Q-05 (tự viết).
- 03/12/2026: ký duyệt. Q-02 chọn QuickJS; Q-07..Q-11 theo đề xuất.
- 03/12/2026 (sau khi kiểm source): BR-01 lấy danh sách model bằng `ir.model.get_available_models()`. Ý nghĩa không đổi.
- 03/12/2026: nghiệm thu, xem `odoo-code-mode-mcp-acceptance.md`. AC-02 chạy với user chỉ có quyền Kho, vì user Bán hàng trong Odoo 18 vẫn đọc được hóa đơn.
- 04/12/2026: sửa G-01 (thêm hàm giờ địa phương) và G-02 (spec lưu đĩa và làm mới ngầm).
- 04/12/2026: rà soát chéo Claude và Gemini, chi tiết ở biên bản nghiệm thu.
  - BR-05: bỏ `default_get`, vì một số giá trị mặc định lấy số từ bộ đếm, tức là có ghi.
  - BR-10: chặn thêm `fields: null/false` và `read_group` dạng `alias:agg(field)`; ẩn trường riêng của nhân viên trên cả `res.users`.
  - Khi script không ghi rõ danh sách trường, server chỉ lấy các trường lưu trong DB, không lấy trường HTML.
- 04/12/2026: BR-10 (theo đánh giá "dùng thực tế được chưa"). Danh sách ẩn của công ty (`ODOO_MCP_HIDDEN`) giờ được **gộp** với danh sách mặc định. Trước đây file này thay thế hẳn danh sách mặc định, nên dễ vô tình bỏ ẩn tài khoản ngân hàng và hồ sơ nhân viên. Muốn thay thế thì ghi rõ `replaceDefaults: true`. File sai cấu trúc thì server dừng và báo rõ lỗi. Có thêm file mẫu `hidden.example.json` cho giá vốn và biên lợi nhuận.
- 04/12/2026: **hỗ trợ Odoo 20** (mục 11). Thêm BR-13, BR-14, AC-15..AC-19; sửa BR-04 và AC-11. Trong lúc làm, phát hiện và sửa thêm:
  - `odoo.read` hỏng trên Odoo 18, vì `ids` phải là tham số vị trí;
  - danh sách ẩn mặc định thiếu một số trường riêng của nhân viên (giới tính, hôn nhân, con cái, tuổi, mã PIN, giấy tờ), nay đã bổ sung cho cả hai bản;
  - `hidden.example.json` còn hở giá vốn qua `stock.quant.value`, `product.product.avg_cost/total_value` và `stock.move.price_unit`, nay đã ẩn.
- 05/12/2026: ký v2 cùng mockup; người dùng có thể chỉnh sau (mục 10 ghi lại khi có).
- 05/12/2026: bản nháp **v2, ghi có xác nhận** (mục 12): BR-15..BR-25, AC-20..AC-33, Q-14..Q-16; sửa giới hạn ở BR-02, BR-06.
- 05/12/2026: **code v2** (sau khi kiểm source, xem cuối `docs/context-brief.md`). Lệch so với bản ký:
  - BR-15, BR-16: allowlist khai cả **tham số được phép** của từng method (`kind: reason | value`); tham số khác bị chặn. Lý do: `crm.lead.action_set_lost(**values)` ghi mọi khóa được truyền.
  - Mục 12.4: đánh dấu thua chỉ chọn **lý do thua có sẵn** (`lost_reason_id`, hộp hiện tên). Ghi chú tự do không đi qua wizard `crm.lead.lost`, vì wizard cần `create`.
  - BR-15: danh sách method không khai được gồm thêm `write` (dùng mục `fields`), `copy_data`, `load`, `name_create`, `web_save`, `with_company`, `with_context`, `with_env`, `browse`.
  - BR-21: mỗi **bản ghi** chạy bằng một lệnh Odoo riêng (không gộp nhiều id vào một lệnh), để kết quả nói đúng bản ghi nào đã chạy, lỗi hay chưa chạy.
  - BR-20: client không có elicitation thì script vẫn chạy hết (các lệnh đọc trả kết quả), còn lệnh ghi được báo `writes.status: unsupported`, không ném lỗi giữa script.
  - Q-15: ghi chú chatter cần user có email (Odoo đòi email người gửi). Thiếu email thì thay đổi vẫn giữ, kết quả nói rõ ghi chú không đăng được và vì sao.
  - Phát hiện khi chạy IT: `sale.order.write()` ở Odoo 18 có cài Kho bị `sale_stock` override thành `write(self, values)`, nên truyền `vals=` theo tên bị lỗi. Server truyền `vals` theo vị trí trên Odoo 18, và trên Odoo 20 (JSON-2 chỉ nhận theo tên) thử `vals` rồi `values`.
  - Thêm biến `ODOO_MCP_MAX_CHANGES` (20) và `ODOO_MCP_CONFIRM_TIMEOUT_MIN` (10) cho hai con số ở BR-17, BR-21.
  - Server báo lỗi rõ khi đăng nhập được nhưng Odoo lỗi lúc đọc chính user đó (gặp trên một Odoo 18 có record rule tùy biến hỏng).
- 05/12/2026: **rà chéo v2 với Gemini** (bản `git archive` sạch key; Claude kiểm từng điểm trên code trước khi sửa). Gemini nêu 8 điểm, sửa cả 8, mỗi điểm có test hồi quy:
  - tham số hay method tên `toString`, `constructor`… lọt qua kiểm tra allowlist và không hiện trong hộp (Odoo sẽ báo trường không tồn tại nên không ghi được trường thật, nhưng vẫn là lỗ hổng);
  - một id không đọc được làm cả lô đọc bị lỗi, hộp mất tên và giá trị cũ của các bản ghi hợp lệ;
  - giá trị mới bị bỏ thẻ HTML và cắt ở 120 ký tự, nên hộp có thể hiện khác cái sẽ ghi. Nay hiện đủ, trên một dòng; chữ tối đa 2.000 ký tự; không ghi trường HTML;
  - chuỗi có xuống dòng giả được một dòng thay đổi khác trong hộp;
  - ẩn `display_name` mà không khai trường hiển thị thì lệnh đọc cho hộp gửi danh sách trường rỗng (Odoo trả mọi trường);
  - cùng một trường đổi hai lần thì hộp hiện sai giá trị cũ ở lần hai;
  - hủy tool call sau khi đồng ý chưa dừng các thay đổi còn lại;
  - ô lý do không có nháp vẫn gửi `default: ""` trái với `minLength: 1`.
- 05/12/2026: **rà soát lần 2** (agent Claude độc lập, vì Gemini hết hạn mức), chi tiết R-20..R-29 ở biên bản nghiệm thu. Lệch so với bản ký:
  - BR-18: số trong hộp hiện đủ chữ số; ngày giờ ghi "(UTC)"; ký tự ẩn hoặc đảo chiều bị bỏ.
  - BR-21: method trả về wizard (`ir.actions.act_window`) bị coi là chưa xong và làm dừng lô; mỗi lệnh sau khi đồng ý có giới hạn 60 giây.
  - BR-23: thêm một dòng nhật ký ngay khi người dùng đồng ý, trước lệnh ghi đầu tiên.
  - BR-15: không khai được `update`, `web_save_multi`.

## 11. Hỗ trợ Odoo 20 (04/12/2026)

Người dùng yêu cầu: "viết cho cả odoo 18 và 20", chọn làm server hỗ trợ Odoo 20 trước rồi mới viết tài liệu. Những gì Odoo 20 đổi so với 18 đã được kiểm trong mã nguồn, có dẫn dòng ở `docs/context-brief.md`. Thêm BR-13, BR-14 và AC-15..AC-19. BR-04 nay nhận cả 18.x và 20.x.

Quyết định khi nghiệm thu:
- **Q-12** Claude đề xuất chỉ nhận key chỉ đọc trên Odoo 20. Người dùng chọn ngược lại (04/12/2026: "cho phép nhé. có thể theo phân quyền của họ thì tốt"): nhận cả key thường, quyền đọc theo phân quyền Odoo của từng user. Key chỉ đọc vẫn được khuyên dùng, và bắt buộc được bằng `ODOO_MCP_REQUIRE_RO_KEY=1` (BR-14).
- **Q-13** Không hỗ trợ Odoo 19 (người dùng xác nhận 04/12/2026: "không hỗ trợ odoo 19 nhé"). Hướng xây đã sẵn: bản 19 có JSON-2 nhưng `read_group` vẫn theo kiểu cũ. Thêm khi có người cần.

## 12. Ghi có xác nhận (v2, ký ngày 05/12/2026)

### 12.1 Bối cảnh và quyết định

Người dùng yêu cầu ngày 05/12/2026: mở quyền ghi, **mục tiêu là phê duyệt trong ERP và chuyển stage trên pipeline**. Cách làm theo đề xuất của Claude: chỉ ghi qua allowlist, mỗi lần ghi có hộp xác nhận do server bật lên (MCP elicitation), client không có hộp này thì không ghi được.

Vì sao không dùng cách xác nhận 2 bước (plan rồi `confirm(mã)`): AI thấy mã trong kết quả tool nên tự confirm được, tức là không có người nào thật sự đồng ý (phát hiện ngày 03/12/2026). Hộp elicitation do client hiện thẳng cho người dùng, AI không bấm thay được.

Bằng chứng đã kiểm ngày 05/12/2026:
- Thư viện `@modelcontextprotocol/sdk` có `elicitInput`, và báo lỗi "Client does not support form elicitation" khi client không khai báo khả năng này. Server dựa vào lỗi đó để chặn ghi.
- Claude Code 2.1.337 khai báo hỗ trợ elicitation dạng form và url (kiểm bằng `scripts/elicitation-probe.mjs`).
- Claude Desktop: **chưa biết**, chờ người dùng thử bằng `scripts/elicitation-probe.mjs` trên máy trạm (Q-14).

Đã chốt trong vòng phỏng vấn ngày 05/12/2026:

| # | Câu hỏi | Chọn |
|---|---|---|
| 1 | Bản đầu ghi được gì | **Duyệt/từ chối của `multi_level_approval`**, **chuyển stage pipeline** (`crm.lead`, `project.task`), và **quản trị tự khai thêm** method khác |
| 2 | Một script ghi nhiều bản ghi | **Một hộp liệt kê đủ từng thay đổi**, đồng ý hết hoặc từ chối hết, tối đa 20 thay đổi |
| 3 | Lý do từ chối | **AI soạn sẵn trong hộp, người dùng sửa được** trước khi đồng ý |
| 4 | Giới hạn script | Mức giữa do Claude đề xuất: 60 giây, 200 lần gọi, 10.000 dòng, 128 MB (BR-02, BR-06 sửa lại) |

### 12.2 Vai trò thêm

| Vai trò | Làm gì |
|---|---|
| Người duyệt | Nhờ AI duyệt hoặc từ chối đề nghị đang chờ mình, đọc hộp xác nhận rồi đồng ý hoặc không |
| Nhân viên kinh doanh / dự án | Nhờ AI chuyển stage cơ hội hoặc công việc |
| Quản trị | Khai allowlist ghi; không khai thì server vẫn chỉ đọc như v1 |

### 12.3 Quy trình: duyệt qua AI

1. Người duyệt hỏi: "Duyệt hết các đề nghị thanh toán dưới 5 triệu đang chờ tôi, còn TT-0011 thì từ chối vì thiếu hóa đơn VAT".
2. AI gọi `search` để biết model và method nào được ghi (`spec.writes`).
3. AI gọi `execute`. Script đọc các đề nghị chờ duyệt, rồi gọi `odoo.action('mla.request', 'action_approval_approve', [ids])` và `odoo.action('mla.request', 'action_approval_reject', [11], { reason: 'Thiếu hóa đơn VAT' })`.
4. Các lệnh ghi **chưa chạy**. Script chạy xong, server gom các lệnh ghi lại, đọc tên và các trường hiển thị của từng bản ghi, rồi bật **một hộp xác nhận** liệt kê đủ từng thay đổi. Lý do từ chối là ô sửa được, điền sẵn câu AI soạn.
5. Người duyệt đồng ý → server chạy lần lượt từng lệnh bằng key của người đó. Từ chối hoặc đóng hộp → không lệnh nào chạy.
6. Kết quả trả AI: từng lệnh thành công hay lỗi (lỗi Odoo giữ nguyên loại, ví dụ "không phải lượt của bạn"). AI báo lại cho người dùng.

### 12.4 Ma trận ghi mặc định (file mẫu `writes.example.json`)

| Model | Được ghi | Hiện trong hộp | Ghi chú |
|---|---|---|---|
| `mla.request` | `action_approval_approve()`, `action_approval_reject(reason)` | số phiếu, loại, số tiền, người đề nghị | Chỉ khi DB có module `multi_level_approval`. Odoo tự kiểm có đúng lượt duyệt của user không |
| `crm.lead` | `write` trường `stage_id`; `action_set_won()`; đánh dấu thua kèm lý do | tên cơ hội, khách, doanh thu dự kiến, stage cũ → mới | Cách đánh dấu thua trên Odoo 18 và 20 (method hay wizard `crm.lead.lost`) kiểm ở odoo-workflow |
| `project.task` | `write` trường `stage_id` | tên công việc, dự án, stage cũ → mới | |

Không có file allowlist thì không ghi được gì.

### 12.5 Quy tắc nghiệp vụ

- **BR-15** Ghi bị tắt khi quản trị không khai allowlist (`ODOO_MCP_WRITES` trỏ tới file JSON). File khai theo model: các trường được `write`, các method được gọi, tham số nào là "lý do", và các trường hiện trong hộp xác nhận. File sai cấu trúc thì server không khởi động và báo rõ lỗi. Method bắt đầu bằng `_`, cùng `unlink`, `create`, `copy`, `sudo`, `with_user` thì **không khai được**, kể cả khi quản trị ghi vào file.
- **BR-16** Script ghi bằng `odoo.write(model, ids, vals)` và `odoo.action(model, method, ids, kwargs)`. Lệnh ngoài allowlist, hoặc `write` có trường ngoài danh sách được phép, bị chặn ngay trong sandbox như BR-05. Trường trong danh sách ẩn (BR-10) không ghi được.
- **BR-17** Các lệnh ghi **không chạy trong lúc script chạy**. Server gom chúng lại theo thứ tự và chỉ chạy sau khi người dùng đồng ý. Script nhận về một giá trị "đang chờ xác nhận", không phải kết quả ghi, nên không dùng được kết quả ghi để quyết định tiếp. Mỗi lần `execute` có tối đa **20** thay đổi (mỗi bản ghi trong một lệnh tính là một thay đổi). Vượt thì cả lần chạy bị dừng, không hộp nào hiện, và lỗi nói AI chia nhỏ ra.
- **BR-18** Trước khi ghi, server bật **một hộp xác nhận** bằng MCP elicitation, liệt kê từng thay đổi: thao tác (nhãn trong allowlist, ví dụ "Duyệt"), tên bản ghi, các trường hiển thị, và với `write` là giá trị cũ → mới (tên stage, không phải id). Server tự đọc các thông tin này từ Odoo bằng quyền của người dùng, không lấy từ chữ AI đưa. Người dùng đồng ý hết hoặc từ chối hết.
- **BR-19** Tham số được khai là "lý do" hiện thành ô sửa được trong hộp, điền sẵn câu AI soạn. Giá trị gửi Odoo là giá trị **sau khi người dùng sửa**. Ô lý do để trống thì không cho đồng ý.
- **BR-20** Client không hỗ trợ elicitation thì mọi lệnh ghi bị từ chối với lỗi nói rõ lý do, các lệnh đọc vẫn chạy. Không có cách nào khác để xác nhận (không có tool `confirm`).
- **BR-21** Người dùng đồng ý → server chạy từng lệnh theo thứ tự bằng uid và key của người dùng (BR-03), mỗi lệnh là một giao dịch riêng của Odoo. Lệnh nào lỗi thì **dừng ở đó**, các lệnh sau không chạy, các lệnh trước đã chạy vẫn giữ. Kết quả trả AI liệt kê từng thay đổi: đã chạy, lỗi (kèm loại lỗi Odoo) hay chưa chạy. Người dùng từ chối, đóng hộp hoặc để quá **10 phút** → không lệnh nào chạy, kết quả nói rõ người dùng không đồng ý, và mô tả tool dặn AI không tự gửi lại cùng thay đổi khi người dùng chưa yêu cầu.
- **BR-22** Thời gian chờ người dùng trả lời hộp không tính vào giới hạn thời gian của script (BR-02).
- **BR-23** Nhật ký (BR-11) ghi thêm cho mỗi lần có ghi: model, thao tác, id bản ghi, người dùng chọn gì (đồng ý / từ chối / đóng / hết giờ / client không hỗ trợ), và kết quả từng lệnh. Không ghi giá trị trường hay nội dung lý do.
- **BR-24** Spec (`search`) có thêm `spec.writes`: các model, trường và method được ghi theo allowlist, cùng giới hạn 20 thay đổi, để AI biết trước được làm gì. Khi ghi đang bật, tool `execute` không còn khai `readOnlyHint`.
- **BR-25** Với Odoo 20, key chỉ đọc (`ro_…`) không ghi được. Server phát hiện khi khởi động: allowlist có khai mà key chỉ đọc thì ghi bị tắt, spec ghi chú lý do. Bật `ODOO_MCP_REQUIRE_RO_KEY=1` cùng allowlist là cấu hình mâu thuẫn, server không khởi động.
- **BR-02, BR-06 (sửa)** Giới hạn mặc định mới: **60 giây**, **128 MB**, **200** lần gọi Odoo, **10.000** dòng mỗi lần chạy. Giữ 500 dòng mỗi lần gọi, 80 dòng khi không ghi limit, và 50 KB kết quả.

### 12.6 Kịch bản nghiệm thu

| AC | Vai trò | Given / When / Then | BR | Kiểm bằng |
|---|---|---|---|---|
| AC-20 | Quản trị | Không khai `ODOO_MCP_WRITES` → `odoo.write` / `odoo.action` bị chặn như v1, không hộp nào hiện. File khai `unlink` hoặc `_compute_x` → server không khởi động | 15 | UT |
| AC-21 | Người duyệt | Có 3 đề nghị chờ mình: nhờ AI duyệt 2, từ chối 1 → **một** hộp liệt kê 3 dòng có số phiếu, số tiền, người đề nghị, ô lý do điền sẵn. Đồng ý → 2 phiếu chuyển bước tiếp, 1 phiếu bị từ chối với đúng lý do người dùng đã sửa; chatter của phiếu ghi tên người duyệt | 16, 17, 18, 19, 21 | IT, MC |
| AC-22 | Người duyệt | Cùng yêu cầu như AC-21 nhưng bấm từ chối trong hộp → không phiếu nào đổi; AI báo người dùng không đồng ý và không tự gửi lại | 21 | IT, MC |
| AC-23 | Người duyệt | Nhờ AI duyệt phiếu không phải lượt của mình → hộp vẫn hiện (server không đoán quyền), đồng ý → Odoo báo lỗi, phiếu không đổi, các lệnh sau trong cùng lô không chạy | 03, 21 | IT |
| AC-24 | Nhân viên kinh doanh | "Chuyển cơ hội Lắp đặt kho sang Đàm phán" → hộp ghi "Đề xuất → Đàm phán" bằng tên stage; đồng ý → stage đổi trên kanban CRM | 16, 18 | IT, MC |
| AC-25 | Nhân viên kinh doanh | Script ghi `crm.lead` trường `expected_revenue` (ngoài allowlist) → bị chặn trong sandbox, Odoo không bị gọi | 16 | UT |
| AC-26 | Người dùng | Script ghi 21 thay đổi → dừng, không hộp nào hiện, lỗi nói chia nhỏ | 17 | UT |
| AC-27 | Người dùng | Client không hỗ trợ elicitation (client giả) → lệnh ghi bị từ chối với lỗi rõ ràng; lệnh đọc trong cùng script vẫn chạy | 20 | UT |
| AC-28 | Người dùng | Để hộp mở quá 10 phút → không lệnh nào chạy; script không bị tính quá giờ trong lúc chờ | 21, 22 | UT |
| AC-29 | Quản trị | Sau AC-21..24: nhật ký có đủ model, thao tác, id, lựa chọn và kết quả; không có giá trị trường, lý do hay API key | 23, 03 | UT, IT |
| AC-30 | Người dùng | `search` → `spec.writes` liệt kê đúng allowlist và giới hạn 20 | 24 | UT |
| AC-31 | Quản trị, Odoo 20 | Allowlist có khai, key chỉ đọc → ghi tắt, spec ghi lý do, đọc vẫn chạy. Thêm `ODOO_MCP_REQUIRE_RO_KEY=1` → không khởi động | 25 | UT, IT |
| AC-32 | Người dùng | Script đọc 9.000 dòng trong 200 lần gọi, chạy 45 giây → chạy hết; dòng thứ 10.001 hoặc lần gọi thứ 201 → dừng, báo giới hạn | 02, 06 | UT |
| AC-33 | Nhân viên dự án | Chuyển một công việc `project.task` sang stage khác → hộp ghi stage cũ → mới; đồng ý → đổi trên kanban dự án | 16, 18 | IT |

AC-21..AC-24 và AC-33 chạy trên cả Odoo 18 và Odoo 20, trừ phần `mla.request` chỉ chạy trên Odoo 18 vì module duyệt mới có bản 18.

### 12.7 Câu hỏi còn mở

- **Q-14** Claude Desktop có hiện hộp elicitation không. **Kết quả thử ngày 05/12/2026 (người dùng chạy `scripts/elicitation-probe.mjs` trong Claude Desktop bản Microsoft Store): không.** Client tự báo tên `local-agent-mode-elicitation-probe` 1.0.0, `elicitation: null`; cả `probe_confirm`, `probe_reason`, `probe_checklist` đều trả `shown: false` với lỗi "Client does not support form elicitation". Theo BR-20, **người dùng Claude Desktop chỉ đọc được; muốn duyệt hay chuyển stage thì dùng Claude Code** (2.1.337 có hỗ trợ). Không đổi code. Hướng khác cho Desktop ghi ở Q-17.
- **Q-15** (chốt 05/12/2026: **có**) Có ghi thêm một dòng vào chatter của bản ghi, ví dụ "Thực hiện qua trợ lý AI", để người khác trong Odoo biết thao tác đi qua AI không? Claude đề xuất **có**: v1 không có nhật ký tập trung, chatter là chỗ duy nhất cả công ty cùng thấy. Cái giá là thêm một lệnh `message_post` sau mỗi thay đổi, và user cần quyền đăng ghi chú trên bản ghi đó.
- **Q-16** (05/12/2026: người dùng bảo "từ từ đã", **hoãn**, chưa cài gì) Cài thêm app CRM và Dự án vào Odoo thử (18 và 20) để chạy AC-24 và AC-33. Claude đề xuất **có**, không ảnh hưởng tới dữ liệu demo đang dùng cho D-1..D-5.
- **Q-17** Cổng xác nhận cho client không có elicitation, như Claude Desktop. Claude đề xuất **để sau**, ghi lại các hướng đã cân nhắc:
  - **Hộp thoại của hệ điều hành** do chính server bật trên máy người dùng (server chạy stdio ngay trên máy đó). AI không bấm được, trừ khi client có bật điều khiển máy tính. Không dùng được cho bản HTTP chạy trên server chung.
  - **Xác nhận trong Odoo**: server tạo "lệnh chờ", người dùng bấm duyệt trên giao diện Odoo. Cần một module Odoo, trái với "không cần module riêng".
  - **Hộp hỏi quyền chạy tool của client**: không đủ, vì người dùng có thể chọn "luôn cho phép" và hộp không hiện nội dung thay đổi do server đọc từ Odoo.
