# Biến môi trường và giới hạn

Mọi cấu hình đều là biến môi trường của tiến trình server. Với Claude Desktop, đó là mục `env` của server trong file cấu hình (xem [cài đặt, bước 5](../how-to/cai-dat-cho-nhan-vien.md#5-thêm-cấu-hình-nếu-cần)).

## Kết nối (bắt buộc)

| Biến | Nội dung |
|---|---|
| `ODOO_URL` | Địa chỉ Odoo, ví dụ `https://odoo.congty.vn`. Dấu `/` ở cuối được bỏ đi |
| `ODOO_DB` | Tên database |
| `ODOO_LOGIN` | Login của user. Trên Odoo 20, server kiểm key có đúng là của login này không |
| `ODOO_API_KEY` | API key của user, không phải mật khẩu. Odoo 20 nên dùng key chỉ đọc |

## Bảo mật và nhật ký

| Biến | Mặc định | Nội dung |
|---|---|---|
| `ODOO_MCP_HIDDEN` | danh sách có sẵn | Đường dẫn file JSON ẩn thêm model và trường. Được gộp với [danh sách mặc định](danh-sach-an.md) |
| `ODOO_MCP_REQUIRE_RO_KEY` | tắt | Chỉ cho Odoo 20: `1` để từ chối key thường, bắt mọi người dùng key chỉ đọc. Không dùng chung với `ODOO_MCP_WRITES` được (key cũ không xác định được quyền cũng bị từ chối) |
| `ODOO_MCP_WRITES` | tắt (chỉ đọc) | Đường dẫn file JSON khai các thao tác ghi được phép. Xem [Cho trợ lý duyệt đề nghị và chuyển stage](../how-to/bat-ghi-co-xac-nhan.md) |
| `ODOO_MCP_LOG` | `~/.odoo-code-mode-mcp/audit.jsonl` | File nhật ký, mỗi lần `execute` một dòng. `off` để tắt (chỉ chế độ đọc; thao tác ghi cần nhật ký tin cậy) |
| `ODOO_MCP_LOG_DOMAINS` | tắt | `1` để ghi cả domain vào nhật ký, chỉ dùng khi gỡ lỗi |

Một dòng nhật ký gồm: thời điểm, số lần gọi Odoo, các model đã đọc, số dòng, thời gian chạy, loại lỗi nếu có. Lần chạy có đề xuất ghi thì có thêm mục `writes`: người dùng chọn gì (`accepted`, `declined`, `cancelled`, `timeout`, `unsupported`, `empty-reason`, `not-asked`) và với từng thay đổi là model, thao tác, id bản ghi, kết quả. Khi người dùng đồng ý, server ghi thêm một dòng `phase: before-run` (model, thao tác, các id) **trước** lệnh ghi đầu tiên, để nếu server bị tắt giữa chừng vẫn biết đã có lệnh ghi được duyệt. Nhật ký không có API key, không có dữ liệu đọc được, không có giá trị trường hay nội dung lý do, và không có domain (trừ khi bật `ODOO_MCP_LOG_DOMAINS`). Nhật ký gồm actorUid, instanceId và runId (UID người dùng, mã máy chủ/cơ sở dữ liệu và mã lần chạy). Không ghi được dòng before-run xuống đĩa thì không thực hiện thay đổi. Server đọc lại bản ghi trước khi chạy; nếu thay đổi hoặc không xác minh được thì yêu cầu xác nhận mới. Đây không phải kiểm tra/ghi nguyên tử trong Odoo.

## Spec

| Biến | Mặc định | Nội dung |
|---|---|---|
| `ODOO_MCP_SPEC_CACHE` | `~/.odoo-code-mode-mcp/spec-cache` | Thư mục lưu spec giữa các lần khởi động. `off` để tắt |
| `ODOO_MCP_SPEC_TTL_MIN` | `60` | Sau bao nhiêu phút thì dựng lại spec ngầm |

## Giới hạn

| Biến | Mặc định | Giới hạn |
|---|---|---|
| `ODOO_MCP_TIMEOUT_MS` | `60000` | Thời gian chạy một script, tính bằng mili giây. Thời gian chờ người dùng trả lời hộp xác nhận không tính vào đây |
| `ODOO_MCP_MEMORY_MB` | `128` | Bộ nhớ sandbox của `execute` |
| `ODOO_MCP_SEARCH_MEMORY_MB` | `256` | Bộ nhớ sandbox của `search` (spec lớn) |
| `ODOO_MCP_MAX_RPC` | `200` | Số lần gọi Odoo trong một lần chạy |
| `ODOO_MCP_DEFAULT_LIMIT` | `80` | Số dòng mỗi lần gọi khi script không ghi `limit` |
| `ODOO_MCP_MAX_LIMIT` | `500` | Số dòng tối đa mỗi lần gọi, và số id tối đa của `read` |
| `ODOO_MCP_MAX_TOTAL_ROWS` | `10000` | Tổng số dòng đọc trong một lần chạy |
| `ODOO_MCP_MAX_OUTPUT_KB` | `50` | Kích thước tối đa của kết quả trả về |
| `ODOO_MCP_MAX_CHANGES` | `20` | Số thay đổi tối đa một lần chạy được đề xuất (mỗi bản ghi của mỗi lệnh ghi là một thay đổi) |
| `ODOO_MCP_CONFIRM_TIMEOUT_MIN` | `10` | Số phút hộp xác nhận chờ người dùng trả lời |

Giá trị phải là số nguyên dương, sai thì server không khởi động. Vượt giới hạn thời gian, bộ nhớ, số lần gọi hay tổng số dòng thì lần chạy dừng với `LimitError`, kể cả khi script tự bắt lỗi.

## Phiên bản Odoo

Server nhận Odoo **18.x** và **20.x**:

| | Odoo 18 | Odoo 20 |
|---|---|---|
| Đọc phiên bản | `common.version` qua `/jsonrpc` | `GET /json/version` |
| Giao thức | JSON-RPC `/jsonrpc` | JSON-2 `/json/2/<model>/<method>` |
| Xác thực | `common.authenticate` với login và key | Key gửi trong header `Authorization: bearer` |
| Key chỉ đọc | không có | nên dùng; bắt buộc khi `ODOO_MCP_REQUIRE_RO_KEY=1` |
