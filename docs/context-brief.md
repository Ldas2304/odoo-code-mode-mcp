# Context Brief — Odoo 18 RPC (đã kiểm ngày 03/12/2026)

Nguồn: image `odoo:18.0` (`odoo/release.py:15` → `version_info = (18, 0, 0, FINAL, 0, '')`).
Đường dẫn tính từ `/usr/lib/python3/dist-packages/odoo/`. Server không cài addon nào, chỉ gọi RPC.

| Layer | Symbol | Source (file:line) | Hành vi gốc | Dùng thế nào | BR |
|---|---|---|---|---|---|
| controller | `/jsonrpc` | `addons/base/controllers/rpc.py:174` | `type='json', auth="none"` | điểm gọi duy nhất | 03 |
| method | `common.version` | `service/common.py:33`, trả `server_version_info` `:15` | không cần đăng nhập | kiểm `server_version_info[0] == 18` | 04 |
| method | `object.execute_kw` | `service/model.py:81` | gọi method của model với uid | mọi lệnh gọi | 03 |
| security | chặn method riêng | `service/model.py:44` | tên bắt đầu `_`, `_api_private`, unsafe → lỗi | server chặn trước, Odoo chặn lần nữa | 05 |
| model | `ir.model` ACL | `addons/base/security/ir.model.access.csv:18` | `base.group_user` có `perm_read = 0` | **không** đọc `ir.model` trực tiếp | 01 |
| method | `ir.model.get_available_models` | `addons/web/models/ir_model.py:48`, điều kiện `:37-45` | user nội bộ, `has_access("read")`, bỏ transient/abstract; trả `{model, display_name}` | nguồn danh sách model cho spec | 01 |
| method | `has_access` | `models.py:4459` | trả bool, không private | không cần gọi riêng, `get_available_models` đã dùng | 01 |
| method | `fields_get` | `models.py:3763` | `@api.model`; bỏ trường user không được xem (`is_accessible`) | thuộc tính trường cho spec | 01, 10 |
| method | `search_read` | `models.py:6136` | `limit=None` = không giới hạn | server tự thêm limit | 06 |
| method | `read_group` | `models.py:2819` | `@api.model @api.readonly`, `limit=None` | server tự thêm limit | 06 |
| method | `search_count`, `name_search` | `models.py:1731`, `:1885` | đọc | cho phép | 05 |
| method | `default_get` | `models.py:1639`; `stock/models/stock_lot.py:42` | giá trị mặc định có thể gọi `ir.sequence.next_by_code` (ghi) | **chặn** (04/12/2026) | 05 |
| company | `allowed_company_ids` | `api.py:715-720`, `:745-750` | công ty ngoài quyền → `AccessError("Access to unauthorized or invalid companies.")` | server chặn trước, Odoo chặn lần nữa | 09 |
| error | `serialize_exception` | `http.py:432-442` | trả `name`, `message`, **`debug` (traceback)**, `arguments`, `context` | chỉ giữ loại lỗi rút gọn và `message`, bỏ `debug` | 08 |

Thay đổi so với tài liệu yêu cầu: BR-01 lấy danh sách model bằng `ir.model.get_available_models` thay vì `ir.model` + `has_access` (cùng ý nghĩa, đúng với quyền của user thường).

# Context Brief — Odoo 20 (đã kiểm ngày 04/12/2026)

Nguồn: image `odoo:20.0` (`release.py:15` → `version_info = (20, 0, 0, FINAL, 0, '')`, bản `20.0-20261203`). Mỗi dòng đã chạy thử trên database thử (`test/odoo20`, cổng 8170).

| Layer | Symbol | Source (file:line) | Hành vi gốc | Dùng thế nào | BR |
|---|---|---|---|---|---|
| controller | `/json/version` | `addons/rpc/controllers/__init__.py:24` | `GET`, không cần đăng nhập, trả `version_info` | đọc phiên bản trước khi đăng nhập; Odoo 18 không có (404) thì dùng `common.version` | 04 |
| controller | `/jsonrpc` | `addons/rpc/controllers/jsonrpc.py:12-15`, `__init__.py:6-11` | vẫn chạy, nhưng **ngừng hỗ trợ từ 19, bỏ ở 22**, và ghi WARNING mỗi lần gọi | **không dùng** với Odoo 20 | 13 |
| controller | `/json/2/<model>/<method>` | `addons/rpc/controllers/json2.py:49-91` | `auth='bearer'`, `bearer_scope='rpc'`; tham số theo tên, `ids` cho method của bản ghi (`signature.bind` :82) | mọi lệnh gọi trên Odoo 20 | 03, 13 |
| security | API key scope | `addons/base/models/ir_http.py:344`; `res_users.py:1624` (`scope` bắt buộc), `:1885` (chỉ có `rpc`) | key phải có scope `rpc` | key tạo trong Preferences có sẵn scope này | 03 |
| security | key chỉ đọc | `tools/api_key.py:12-13,35`; nút "Create Read-only API Key" `addons/base/views/res_users_views.xml:228`; `http/router.py:388,419-426` | key `ro_…_oak` → cursor DB chỉ đọc; lệnh ghi lỗi `ReadOnlySqlTransaction` | nhận cả hai loại key; từ chối key đọc-ghi khi bật `ODOO_MCP_REQUIRE_RO_KEY` (Q-12) | 14 |
| method | `res.users.context_get` | `addons/base/models/res_users.py:794` | trả `uid`, `lang`, `tz` | lấy uid của key; rồi so `login` với `ODOO_LOGIN` | 03 |
| method | `read_group` | `orm/models.py:1932` | **đổi chữ ký** thành `(domain, groupby, aggregates, …)`, trả tuple | không gọi; dùng `formatted_read_group` | 13 |
| method | `formatted_read_group` | `addons/web/models/models.py:1022` | trả dict `{groupby: value, 'f:agg': value, '__count', '__extra_domain'}`; aggregate phải có `:agg` | dịch lời gọi kiểu 18 sang, rồi dựng lại kết quả kiểu 18 (`src/dialect.ts`) | 13 |
| method | `name_search` | `orm/models.py:1593` | tham số `args` đổi tên thành `domain` | đổi tên khi gọi | 13 |
| data | demo | `odoo server --help` | từ 19, database mới **không** có dữ liệu demo nếu không có `--with-demo` | seed bản 20 dùng `--with-demo` | — |
| model | `hr.employee` kế thừa `hr.version` | `addons/hr/models/hr_employee.py:51`; `hr_version.py:172` (`wage`) | lương, hợp đồng, giấy tờ nằm trên `hr.version` và hiện trên `hr.employee` | danh sách ẩn mặc định thêm `hr.version` và các trường này | 10 |
| model | `purchase.order.state` | `addons/purchase/models/purchase_order.py:108-114` | không còn `done` (dùng cờ `locked`) | chỉ ảnh hưởng test | — |
| model | định giá tồn kho | `stock.valuation.layer` không còn; giá trị nằm ở `stock.move.value`, `stock.quant.value`, `product.product.avg_cost/total_value` | — | `hidden.example.json` ẩn các trường này cho cả 18 và 20 | 10 |

Odoo 18: `odoo/api.py:525` (`call_kw`): method của bản ghi (`read`) lấy `ids` ở **tham số vị trí đầu tiên**; truyền `ids` theo tên thì lỗi `IndexError`. Trước 04/12/2026 server truyền theo tên nên `odoo.read` hỏng trên Odoo 18 (Odoo giả trong UT chấp nhận cả hai cách nên không bắt được). Đã sửa: `OdooClient.call` đặt `ids` đúng chỗ cho từng phiên bản, và Odoo giả nay chặt như Odoo thật.
