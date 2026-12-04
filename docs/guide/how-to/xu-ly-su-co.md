# Xử lý sự cố

## Xem log trước

Server ghi lỗi khởi động ra log MCP của Claude Desktop, mỗi dòng bắt đầu bằng `odoo-code-mode-mcp:`.

| Bản Claude Desktop | Log |
|---|---|
| Windows | `%LOCALAPPDATA%\Claude\logs\mcp-server-odoo.log` hoặc `%APPDATA%\Claude\logs\mcp-server-odoo.log` |
| macOS | `~/Library/Logs/Claude/mcp-server-odoo.log` |

Tên file theo tên server, mặc định là `odoo`. Với Claude Code, chạy `claude mcp list` để xem trạng thái.

## Claude Desktop không thấy tool `odoo`

- Desktop chỉ đọc danh sách server lúc khởi động. Thoát hẳn qua khay hệ thống (**Quit**) rồi mở lại. Đóng cửa sổ thôi là chưa đủ.
- Chạy `npm run desktop` khi Desktop còn mở thì app có thể ghi đè file cấu hình. Thoát Desktop, chạy lại lệnh cài.
- Máy có cả bản cài thường lẫn bản Microsoft Store: script sửa file của bản Store trước. Chỉ định file bằng `--config <đường dẫn>` nếu cần.
- Đã chuyển hay xóa thư mục mã nguồn, hoặc chưa chạy `npm run build`: cài lại.

## Server dừng ngay khi khởi động

Đọc dòng lỗi trong log:

| Thông báo | Nguyên nhân | Cách sửa |
|---|---|---|
| `Missing environment variable ODOO_...` | Thiếu biến kết nối | Cài lại bằng `npm run desktop` |
| `This server needs Odoo 18 or 20; ... runs Odoo 17.0` | Sai phiên bản Odoo | Chỉ hỗ trợ 18 và 20 |
| `This Odoo 20 API key can also write...` | Công ty bật `ODOO_MCP_REQUIRE_RO_KEY=1` mà key là key thường | Tạo key chỉ đọc ([hướng dẫn](quan-ly-api-key.md)) |
| `Odoo 20 refused the API key...` | Key sai, hết hạn hoặc đã thu hồi | Tạo key mới |
| `Login "..." was refused by database "..."` | Odoo 18: sai login, key hoặc tên database | Kiểm lại 3 thông tin này |
| `The API key belongs to another user than ODOO_LOGIN` | Odoo 20: key của người khác | Dùng key và login của cùng một người |
| `ODOO_MCP_HIDDEN (...): ...` | File danh sách ẩn sai cấu trúc | Sửa đúng chỗ thông báo chỉ ra |

## Odoo tắt hoặc mạng chập chờn

Nếu lúc khởi động không kết nối được Odoo, server vẫn chạy và ghi `will retry when a tool is called`. Lần hỏi tiếp theo nó tự kết nối lại. Trong lúc Odoo không trả lời, mỗi câu hỏi nhận lỗi `ConnectionError`.

Gặp `did not answer with JSON` nghĩa là có trang khác trả lời thay Odoo, thường là trang bảo trì của proxy hoặc trang đăng nhập VPN. Kiểm lại `ODOO_URL` bằng trình duyệt.

## AI nói không thấy model hoặc trường vừa có

Spec (danh sách model và trường) được làm mới ngầm mỗi 60 phút. Khi script gọi một model chưa có trong spec, server cũng làm mới ngay. Muốn thấy ngay sau khi vừa cài app hay được cấp quyền mới thì khởi động lại Claude Desktop. Xem [Spec và bộ nhớ đệm](../explanation/spec-va-cache.md).

Trường bị ẩn thì không bao giờ có trong spec. Đó không phải lỗi.

## Câu trả lời báo `LimitError`

Script chạm một giới hạn: 30 giây, 100 lần gọi Odoo, 5.000 dòng, hoặc 50 KB kết quả. Thường AI tự viết lại script gọn hơn. Nếu không, hỏi hẹp lại (một khoảng thời gian, một nhóm khách), hoặc nhờ IT nâng giới hạn ([Biến môi trường và giới hạn](../reference/cau-hinh.md)).

## Số liệu sai

Xem [Đối chiếu một con số AI đưa ra](doi-chieu-so-lieu.md).
