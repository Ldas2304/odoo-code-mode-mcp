# Odoo 18 và Odoo 20 khác nhau ở đâu

Người dùng và AI viết script giống hệt nhau trên hai phiên bản. Bài này giải thích những gì server làm ngầm để được như vậy, và những khác biệt vẫn còn lộ ra. Chi tiết kèm dòng mã nguồn Odoo nằm ở [context brief](../../context-brief.md).

## Kết nối

Odoo 18 chỉ có JSON-RPC (`/jsonrpc`). Odoo 20 vẫn giữ `/jsonrpc` nhưng đã đánh dấu ngừng hỗ trợ: theo ghi chú trong mã nguồn, nó sẽ bị bỏ ở Odoo 22, và hiện mỗi lần gọi đều ghi một cảnh báo vào log của Odoo. Nếu cả công ty dùng trợ lý qua `/jsonrpc`, log Odoo sẽ ngập cảnh báo.

Vì vậy, với Odoo 20 server dùng API mới **JSON-2** (`/json/2/<model>/<method>`). Key gửi trong header `Authorization`, tham số truyền theo tên.

Server biết phiên bản bằng cách hỏi `GET /json/version` trước khi đăng nhập. Odoo 18 không có đường này, nên server quay về `common.version` qua JSON-RPC.

## Key chỉ đọc

Odoo 20 có thêm nút **Create Read-only API Key**. Key loại này bắt đầu bằng `ro_`, và Odoo chạy mọi lệnh của nó trên kết nối database chỉ đọc. Lệnh ghi nào lọt tới cũng bị PostgreSQL từ chối.

Dùng key này thì việc "chỉ đọc" không còn dựa riêng vào code của server, mà có Odoo bảo đảm thêm. Server nhận cả key thường, theo quyết định của người dùng khi nghiệm thu. Công ty muốn bắt buộc thì đặt `ODOO_MCP_REQUIRE_RO_KEY=1`. Odoo 18 không có key chỉ đọc.

## `read_group` đổi hẳn

Trong Odoo 20, `read_group` có chữ ký mới `(domain, groupby, aggregates)` và trả về tuple thay vì dict. Script viết theo kiểu 18 mà gọi thẳng sẽ lỗi.

Server giữ cách viết của Odoo 18 cho script, và với Odoo 20 thì:

1. Đổi `fields` kiểu 18 (`amount_total:sum`, `lon_nhat:max(amount_total)`, hoặc tên trường trơn) thành `aggregates` kiểu 20. Tên trường trơn lấy hàm tổng mặc định trong spec.
2. Đổi `orderby` theo tên trường thành thứ tự theo tổng, ví dụ `amount_total desc` thành `amount_total:sum desc`.
3. Gọi `formatted_read_group`, là method trả dict mà giao diện web của Odoo 20 dùng.
4. Dựng lại kết quả với đúng các khóa của Odoo 18: `<trường>_count` hay `__count`, giá trị tổng theo tên trường, nhãn nhóm ngày như `"December 2026"`, `__domain`, `__context`.

Hai thứ của Odoo 18 không được dựng lại: khóa `__range` của nhóm theo ngày, và các nhóm rỗng mà Odoo 18 tự thêm cho giai đoạn bị gập (ví dụ một cột kanban không có bản ghi). Script thường không cần hai thứ này.

## Thay đổi nhỏ khác

- `name_search`: tham số `args` đổi tên thành `domain`. Server tự đổi.
- Odoo 18 cần `ids` của `read` là tham số vị trí, còn JSON-2 nhận theo tên. Server đặt đúng chỗ cho từng bản.

## Khác biệt vẫn còn lộ ra

Dữ liệu và mô hình nghiệp vụ của hai bản không giống nhau, và AI sẽ thấy điều đó qua spec:

| Chỗ | Odoo 18 | Odoo 20 |
|---|---|---|
| Hợp đồng, lương | `hr.contract` | `hr.version`, và `hr.employee` kế thừa các trường của nó |
| Trạng thái đơn mua | có `done` | không còn `done`, thay bằng cờ `locked` |
| Định giá tồn kho | `stock.valuation.layer` | không còn model này; giá trị nằm trên `stock.move`, `stock.quant`, `product.product` |
| `stock.move.name` | có | không còn |

AI luôn tra spec trước khi viết script, nên thường tự dùng đúng tên trường của phiên bản đang nối. Danh sách ẩn mặc định và file mẫu đã có tên của cả hai bản.

## Còn Odoo 19?

Chưa hỗ trợ. Odoo 19 đã có JSON-2 nhưng `read_group` vẫn theo kiểu cũ, nên cần một cách xử lý riêng. Sẽ làm khi có người cần.
