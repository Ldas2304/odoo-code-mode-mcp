# Cài cho một nhân viên trên Odoo thật

Dành cho IT hoặc chính nhân viên đó. Kết quả: Claude Desktop (hoặc Claude Code) trên máy nhân viên hỏi được Odoo của công ty, bằng quyền của nhân viên.

> [!IMPORTANT]
> Kết quả truy vấn đi vào cuộc trò chuyện, tức là được gửi tới Anthropic. Trước khi nối Odoo thật, hỏi lãnh đạo hoặc IT xem công ty có cho phép không, và dùng tài khoản Claude gói công ty (Team hoặc Enterprise).

## Trước khi bắt đầu

- Odoo **18** hoặc **20**. Phiên bản khác thì server không khởi động.
- Máy nhân viên có Node.js 22.12 trở lên và Git.
- Biết 3 thông tin: địa chỉ Odoo (ví dụ `https://odoo.congty.vn`), tên database, và login của nhân viên (thường là email đăng nhập Odoo).

Nếu không biết tên database: mở `https://<địa chỉ Odoo>/web/database/selector`. Trang này có thể bị tắt trên Odoo của công ty, khi đó hỏi người quản trị Odoo.

## 1. Tạo API key

Nhân viên tự tạo key trên tài khoản của mình, theo [Cấp, đổi và thu hồi API key](quan-ly-api-key.md). Với Odoo 20 nên dùng **key chỉ đọc**. Key thường cũng được, trừ khi công ty bật `ODOO_MCP_REQUIRE_RO_KEY=1`.

## 2. Cài mã nguồn

```bash
git clone https://github.com/Ldas2304/odoo-code-mode-mcp.git
cd odoo-code-mode-mcp
npm install
npm run build
```

Để thư mục này ở chỗ cố định, ví dụ `C:\Tools\odoo-code-mode-mcp`. Claude Desktop chạy server từ đúng đường dẫn này, nên dời thư mục đi thì phải cài lại bước 3.

## 3a. Nối với Claude Desktop

Thoát hẳn Claude Desktop (biểu tượng ở khay hệ thống → **Quit**), rồi chạy:

```bash
npm run desktop -- --url https://odoo.congty.vn --db congty --login nhanvien@congty.vn --key <API key>
```

Script tìm file cấu hình của Claude Desktop (bản cài thường, bản Microsoft Store, hoặc macOS), lưu một bản sao, rồi chỉ thêm hay sửa mục `mcpServers.odoo`. Mở lại Claude Desktop là dùng được.

API key được lưu dạng chữ thường trong file cấu hình của Claude Desktop. Vì vậy key này chỉ nên dùng cho server này, để thu hồi riêng được khi cần.

## 3b. Hoặc nối với Claude Code

```bash
claude mcp add odoo \
  -e ODOO_URL=https://odoo.congty.vn -e ODOO_DB=congty \
  -e ODOO_LOGIN=nhanvien@congty.vn -e ODOO_API_KEY=<API key> \
  -- node /duong/dan/odoo-code-mode-mcp/dist/server.js
```

## 4. Kiểm tra

Hỏi một câu mà nhân viên biết đáp án, ví dụ "Tháng này tôi có bao nhiêu đơn bán đã xác nhận?". So con số với màn hình Odoo của chính nhân viên đó. Câu trả lời phải có dòng "Cách tính".

Server không chạy được thì xem [Xử lý sự cố](xu-ly-su-co.md).

## 5. Thêm cấu hình (nếu cần)

Script cài chỉ ghi 4 biến kết nối. Muốn dùng danh sách ẩn của công ty hay đổi giới hạn, thêm biến vào mục `env` của server `odoo` trong file cấu hình Claude Desktop:

```json
"env": {
  "ODOO_URL": "https://odoo.congty.vn",
  "ODOO_DB": "congty",
  "ODOO_LOGIN": "nhanvien@congty.vn",
  "ODOO_API_KEY": "...",
  "ODOO_MCP_HIDDEN": "C:\\Tools\\hidden.congty.json"
}
```

Vị trí file cấu hình:

| Bản Claude Desktop | File |
|---|---|
| Windows, bản cài thường | `%APPDATA%\Claude\claude_desktop_config.json` |
| Windows, bản Microsoft Store | `%LOCALAPPDATA%\Claude-Data\<thư mục>\claude_desktop_config.json` |
| macOS | `~/Library/Application Support/Claude/claude_desktop_config.json` |

Sửa file khi Claude Desktop đã thoát hẳn, vì app có thể ghi đè file trong lúc chạy. Danh sách biến đầy đủ ở [Biến môi trường và giới hạn](../reference/cau-hinh.md).

## Gỡ ra

```bash
npm run desktop -- --remove
```

Sau đó thu hồi API key trong Odoo.
