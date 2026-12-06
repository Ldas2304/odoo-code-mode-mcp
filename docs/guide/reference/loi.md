# Các loại lỗi

Lỗi trả về dưới dạng `{ name, message }`. Trong script, lỗi được ném ra như exception có `e.name` và `e.message`, nên bắt được bằng `try`/`catch`. Traceback phía Odoo không bao giờ được trả ra, và API key không bao giờ có trong thông báo lỗi.

## Lỗi từ server

| `name` | Khi nào | Ví dụ thông báo |
|---|---|---|
| `ReadOnlyError` | Gọi method không nằm trong 7 method đọc qua `odoo.call`; hoặc gọi `odoo.write`/`odoo.action` khi ghi đang tắt (không có allowlist, hay key chỉ đọc của Odoo 20) | `res.partner.write is blocked: this server is read-only. Allowed: ...` |
| `WriteBlockedError` | `odoo.write`/`odoo.action` ngoài allowlist: model, trường, method hay tham số không được khai | `Field crm.lead.expected_revenue cannot be changed through this server. Writable fields of crm.lead: stage_id.` |
| `NeedsOdooScreen` (trong `writes.changes`) | Method được duyệt nhưng Odoo mở một form hỏi thêm (wizard) thay vì làm xong. Không có gì được xác nhận trong form đó; các thay đổi sau trong lô không chạy. Người dùng làm thao tác này trực tiếp trong Odoo | `Odoo opened a form asking for more input instead of finishing "Duyệt"; nothing was confirmed there. The user has to do this one in Odoo.` |
| `TimeoutError` (trong `writes.changes`) | Odoo không trả lời một lệnh ghi trong 60 giây. Không chắc lệnh đã chạy hay chưa; các thay đổi sau không chạy. Mở bản ghi trong Odoo để kiểm tra | `Odoo did not answer within 60 s; this change may or may not have been made. Check the record in Odoo.` |
| `HiddenError` | Đụng tới model hay trường trong danh sách ẩn | `Field hr.employee.wage is hidden by the administrator and cannot be read.` |
| `FieldError` | Trường không có trong spec: gõ sai tên, hoặc user không được xem | `Field sale.order.nope is unknown, hidden, or not readable for you. Use the search tool...` |
| `AccessError` | Model không có trong spec, hoặc công ty ngoài quyền trong `context` | `Model x.y does not exist or you are not allowed to read it.` |
| `TypeError` | Tham số sai kiểu, tham số lạ, `context` có khóa không cho phép, hàm ngày giờ nhận đầu vào sai | `context key "uid" is not allowed. Allowed: allowed_company_ids, active_test` |
| `LimitError` | Vượt giới hạn: thời gian, bộ nhớ, số lần gọi, tổng số dòng, kích thước kết quả, số thay đổi. Cả lần chạy bị dừng, không hộp xác nhận nào hiện | `Run stopped: more than 200 Odoo calls in one execute...` |
| `SandboxError` | Sandbox dừng bất thường | `Sandbox stopped unexpectedly (exit 1)` |

## Lỗi kết nối và khởi động

| `name` | Khi nào |
|---|---|
| `VersionError` | Odoo không phải 18 hay 20 |
| `AuthenticationError` | Sai key hoặc login, key hết hạn, key của người khác (Odoo 20), key đọc-ghi trên Odoo 20 |
| `ConnectionError` | Không kết nối được Odoo, Odoo trả lỗi HTTP, hoặc có trang không phải JSON trả lời thay |

`VersionError` và `AuthenticationError` lúc khởi động làm server dừng hẳn. `ConnectionError` lúc khởi động thì không: server chờ và thử kết nối lại khi có câu hỏi.

## Lỗi từ Odoo

Odoo từ chối thì tên lỗi được giữ nguyên, bỏ phần tiền tố module (`odoo.exceptions.AccessError` thành `AccessError`):

| `name` | Thường do |
|---|---|
| `AccessError` | User không có quyền đọc model hay bản ghi đó |
| `MissingError` | Bản ghi không còn |
| `UserError`, `ValidationError` | Odoo từ chối điều kiện của lời gọi |
| `ValueError` | Domain sai, ví dụ trường không tồn tại hay toán tử sai |
| `AccessDenied` | Odoo 18: key không còn hiệu lực giữa chừng |

## Gợi ý trong `notes`

Không phải lỗi, nhưng đi kèm kết quả:

- Có lần gọi trả về đúng bằng giới hạn dòng: có thể còn dòng chưa đọc, nên dùng `read_group`, `search_count` hoặc `offset` khi cần tổng.
- Script trả về `null` mà không có `return`: nhắc thêm `return`.
