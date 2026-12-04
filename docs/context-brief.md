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
