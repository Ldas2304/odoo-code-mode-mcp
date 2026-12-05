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

# Context Brief — v2 ghi có xác nhận (đã kiểm ngày 05/12/2026)

Nguồn: image `odoo:18.0` (`release.py:15` → 18.0) và `odoo:20.0` (`release.py:15` → 20.0) trên máy thử Ubuntu; module duyệt ở repo `odoo-multi-approval` (Odoo 18). Đường dẫn Odoo tính từ `/usr/lib/python3/dist-packages/odoo/`, dạng `18: file:line / 20: file:line`.

| Layer | Symbol | Source (file:line) | Hành vi gốc | Dùng thế nào | BR |
|---|---|---|---|---|---|
| security | method riêng | 18: `service/model.py:44`, `api.py:448-461` / 20: `orm/decorators.py:289-302` | `_…`, `@api.private`, unsafe → Odoo từ chối | server chặn trước khi khai được vào allowlist | 15 |
| field | `crm.lead.stage_id` | 18: `addons/crm/models/crm_lead.py:134` / 20: `:133` | Many2one `crm.stage`, compute lưu, sửa được | `write` trường `stage_id`; hộp hiện tên stage cũ → mới | 16, 18 |
| method | `crm.lead.action_set_won` | 18: `crm_lead.py:1006-1030` / 20: `:1057-1081` | bỏ lưu trữ, tìm stage `is_won`, ghi `stage_id` + `probability=100` | cho phép, không tham số | 16 |
| method | `crm.lead.action_set_lost(**additional_values)` | 18: `crm_lead.py:999-1004` / 20: `:1051-1055` | lưu trữ rồi **`write(additional_values)` với mọi khóa được truyền** | cho phép **chỉ với khóa `lost_reason_id`** (allowlist khóa cả tham số, xem dưới) | 15, 16 |
| wizard | `crm.lead.lost.action_lost_reason_apply` | 18 và 20: `addons/crm/wizard/crm_lead_lost.py:19-30` | ghi "Lost Comment" từ `lost_feedback` (HTML) rồi gọi `action_set_lost(lost_reason_id=…)` | **không dùng**: cần `create` bản ghi wizard, mà `create` không khai được. Ghi chú tự do khi đánh dấu thua đi qua Q-15 | 15 |
| field | `project.task.stage_id` | 18: `addons/project/models/project_task.py:154` / 20: `:161` | Many2one `project.task.type`, compute lưu, sửa được | `write` trường `stage_id` | 16 |
| method | `mla.request.action_approval_approve()` | `odoo-multi-approval/multi_level_approval/models/mla_approval_mixin.py:419-436` | `check_access('read')`, khóa, `_approval_check_reviewer()` rồi ghi bước bằng sudo; tự đăng chatter | cho phép; Odoo tự báo lỗi khi không đúng lượt (AC-23) | 16, 21 |
| method | `mla.request.action_approval_reject(reason)` | `mla_approval_mixin.py:492-504` | lý do rỗng → `UserError`; cùng kiểm tra như duyệt | cho phép, `reason` là tham số "lý do" (BR-19) | 16, 19 |
| method | `message_post(*, body, message_type, subtype_xmlid, …)` | 18: `addons/mail/models/mail_thread.py:2166-2172` / 20: `:2272-2280` | keyword-only, `body` chuỗi được escape; không private | Q-15: server tự gọi với `message_type='comment'`, `subtype_xmlid='mail.mt_note'` sau mỗi thay đổi thành công | 21 |
| security | `_mail_post_access` | 18: `mail_thread.py:103` / 20: `:148` (mặc định `'write'`); `mla_approval_mixin.py:39` (`'read'`) | cần quyền ghi để đăng, module duyệt hạ xuống quyền đọc | `crm.lead`, `project.task`: người đổi stage đã có quyền ghi; `mla.request`: người duyệt chỉ có quyền đọc nhưng `'read'` đủ. Ghi chú là best-effort: lỗi thì báo trong kết quả, không hoàn tác thay đổi | 21 |
| security | key chỉ đọc khi ghi (20) | 20: `http/router.py:388`, `:419-426` | bearer chỉ đọc dùng cursor chỉ đọc; ghi → `ReadOnlySqlTransaction` trả về client | server không gửi lệnh ghi với key `ro_` (BR-25), Odoo chặn lần nữa | 25 |
| controller | JSON-2 có ghi (20) | 20: `addons/rpc/controllers/json2.py:22-54` | route `/json/2/<model>/<method>`, `readonly` theo `method._readonly` | gọi method ghi như method đọc, cursor đọc-ghi vì method ghi không có `_readonly` | 21 |

Kiểm thêm khi chạy integration test v2 (05/12/2026):

| Layer | Symbol | Source (file:line) | Hành vi gốc | Dùng thế nào | BR |
|---|---|---|---|---|---|
| model | `sale.order.write(values)` | 18: `addons/sale_stock/models/sale_order.py:125`, `sale_project/models/sale_order.py:286` (gốc `sale/models/sale_order.py:1016` vẫn là `vals`) | override đổi tên tham số; tên ngoài cùng trong MRO thắng, nên truyền `vals=` theo tên → `TypeError` | Odoo 18: `vals` theo vị trí sau `ids`; Odoo 20 (JSON-2 chỉ theo tên): thử `vals`, lỗi tên thì `values` | 21 |
| method | `message_post` | 18: `addons/mail/models/mail_thread.py:2934` | user không có email → `UserError("Unable to send message, please configure the sender's email address.")` | best-effort: thay đổi giữ nguyên, kết quả có `chatter: failed` và `chatterError`; seed thử đặt email cho user | 21 |
| rule | `res.partner` ghi | 18: ACL của `base`/`sales_team` | kế toán thử không có quyền sửa liên hệ → `AccessError` dù allowlist cho phép | đúng thiết kế (BR-03); IT ghi trên `sale.order.client_order_ref` | 03 |

Thay đổi so với tài liệu yêu cầu (đã ghi vào mục 10):
- BR-16: allowlist khai **tham số được phép** cho từng method; tham số khác bị chặn. Lý do: `action_set_lost(**additional_values)` ghi mọi khóa, nên chỉ khóa tên method là chưa đủ.
- Mục 12.4: đánh dấu thua chỉ chọn **lý do thua có sẵn** (`lost_reason_id`, hộp hiện tên lý do). Ghi chú tự do không đi qua wizard.
