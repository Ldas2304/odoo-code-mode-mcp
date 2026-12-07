# Nối MCP qua HTTP (server dùng chung, đăng nhập OAuth)

Bản stdio (`dist/server.js`) chạy trên máy từng người: Claude Desktop hay Claude Code tự khởi động nó, và API key nằm trong file cấu hình trên máy đó. Bản HTTP (`dist/http.js`) chạy **một lần trên một máy chủ**. Client nối tới bằng một URL, và mỗi người đăng nhập bằng login và API key Odoo của chính mình. Từ đó mọi truy vấn chạy bằng quyền của người đó.

Hai bản dùng chung phần lõi, nên danh sách ẩn, quyền ghi, hộp xác nhận và audit log giống hệt nhau.

| | stdio | HTTP |
|---|---|---|
| Chạy ở đâu | máy người dùng | một máy chủ, sau HTTPS |
| Client | Claude Desktop, Claude Code | Claude Code; về lý thuyết cả Claude web, điện thoại và các client MCP có OAuth |
| API key nằm ở | file cấu hình client (dạng rõ) | store của server, mã hóa AES-256-GCM |
| Đăng nhập | không có | OAuth 2.1: trang đăng nhập hỏi login + API key Odoo |

Cách luồng chạy từng bước: xem [Luồng đăng nhập và gọi công cụ qua HTTP](../explanation/luong-http-oauth.md).

## 1. Chạy server

Cần Node.js 22.12 trở lên, và repo đã build (`npm install && npm run build`).

```bash
export ODOO_URL=https://odoo.example.com      # Odoo mà mọi người đăng nhập vào
export ODOO_DB=mydb
export ODOO_MCP_PUBLIC_URL=https://mcp.example.com   # địa chỉ HTTPS client dùng
export ODOO_MCP_HTTP_SECRET=$(openssl rand -hex 32)  # ≥ 32 ký tự, giữ cố định
node dist/http.js
```

Server chỉ nghe `127.0.0.1:8787`. Phải đặt một đường hầm hoặc reverse proxy HTTPS ở phía trước (bước 2).

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `ODOO_URL`, `ODOO_DB` | *bắt buộc* | Odoo dùng chung. Không có `ODOO_LOGIN`/`ODOO_API_KEY`: mỗi người tự nhập khi đăng nhập. |
| `ODOO_MCP_PUBLIC_URL` | *bắt buộc* | URL HTTPS công khai, không có `/mcp` ở cuối. Phải khớp đúng địa chỉ client gọi, vì nó nằm trong metadata OAuth. |
| `ODOO_MCP_HTTP_SECRET` | *bắt buộc* | Khóa mã hóa API key trong store. Đổi secret thì key cũ không giải mã được, mọi người phải đăng nhập lại. |
| `ODOO_MCP_HTTP_PORT` | `8787` | Cổng nghe trên `127.0.0.1`. |
| `ODOO_MCP_HTTP_STORE` | `~/.odoo-code-mode-mcp/http/store.json` | Client đã đăng ký, API key (mã hóa), mã băm của token. Quyền file 600. |
| các `ODOO_MCP_*` khác | như bản stdio | `ODOO_MCP_WRITES`, `ODOO_MCP_LOG`, giới hạn… xem [Biến môi trường](../reference/cau-hinh.md). |

> [!WARNING]
> Giữ `ODOO_MCP_HTTP_SECRET` ngoài git và ngoài log. Ai có cả secret lẫn `store.json` thì giải mã được API key của mọi người.

## 2. Đưa ra HTTPS

Client (đặc biệt Claude web) chỉ nối tới địa chỉ HTTPS công khai.

**Thử nhanh, địa chỉ tạm**: Cloudflare quick tunnel, không cần tài khoản:

```bash
cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8787
# in ra https://<tên-ngẫu-nhiên>.trycloudflare.com
```

Lấy URL đó làm `ODOO_MCP_PUBLIC_URL` rồi khởi động lại server. Địa chỉ đổi mỗi lần chạy lại `cloudflared`. Khi đó phải sửa URL trong client và đăng nhập lại.

**Dùng lâu dài**: một tên miền riêng, với named tunnel của Cloudflare hoặc reverse proxy (Caddy, nginx) có chứng chỉ. Server tin đúng **một** lớp proxy phía trước (`trust proxy 1`) để giới hạn số lần đăng nhập sai theo địa chỉ thật của người dùng. Nếu đặt hai lớp proxy, sửa dòng đó trong `src/http.ts`.

Ví dụ hai script dùng khi thử trên máy Ubuntu (đường hầm tạm + server đọc URL từ log đường hầm):

```bash
# tunnel.sh: mở đường hầm, ghi PID và log, in URL
setsid nohup cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8787 >> tunnel.log 2>&1 < /dev/null &
echo $! > tunnel.pid

# server.sh: lấy URL từ log rồi chạy server
URL=$(grep -o "https://[a-z0-9-]*\.trycloudflare\.com" tunnel.log | head -1)
export ODOO_MCP_PUBLIC_URL=$URL ODOO_URL=... ODOO_DB=... ODOO_MCP_HTTP_SECRET="$(cat secret)"
setsid nohup node dist/http.js > server.log 2>&1 < /dev/null &
echo $! > server.pid
```

Kiểm tra từ bên ngoài:

```bash
curl -s https://<địa-chỉ>/.well-known/oauth-authorization-server   # trả JSON metadata
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://<địa-chỉ>/mcp   # 401: cần đăng nhập
```

## 3. Nối client

### Claude Code (đã thử)

```bash
claude mcp add --transport http --scope user odoo-http https://<địa-chỉ>/mcp
```

Mở Claude Code (hoặc khởi động lại phiên đang chạy), gõ `/mcp`, chọn **odoo-http** → **Authenticate**. Trình duyệt mở trang đăng nhập:

1. Kiểm tra dòng "quyền truy cập được trao cho". Với Claude Code, dòng này phải là *máy của bạn (localhost:…)*.
2. Nhập login Odoo và API key (Odoo: **Hồ sơ của tôi → Bảo mật tài khoản → Khóa API**).
3. Bấm **Đăng nhập**. Trình duyệt quay về Claude Code, và Claude Code báo *Signed in and connected*.

Thử: hỏi "các cơ hội CRM của tôi đang ở stage nào". Nếu server bật `ODOO_MCP_WRITES`, nhờ chuyển stage một cơ hội. Hộp xác nhận hiện trong Claude Code, và thay đổi chỉ chạy khi bạn đồng ý.

Khi URL đổi (đường hầm tạm chạy lại):

```bash
claude mcp remove odoo-http -s user
claude mcp add --transport http --scope user odoo-http https://<địa-chỉ-mới>/mcp
```

rồi `/mcp` → Authenticate lại.

### Claude web, Claude Desktop, điện thoại (chưa thử)

Thêm bằng **Settings → Connectors → Add custom connector**, dán `https://<địa-chỉ>/mcp`, rồi bấm Connect để đăng nhập như trên. Connector thêm trên web cũng dùng được trên ứng dụng điện thoại cùng tài khoản.

Chưa thử được vì hai lẽ. Tài khoản Claude của tổ chức chỉ thêm được connector khi quản trị cho phép. Ngoài ra, chưa rõ Claude web có hiện hộp xác nhận ghi hay không. Nếu client không hỗ trợ hộp xác nhận, server **từ chối** mọi thay đổi chứ không tự ghi.

Server chỉ gửi mã đăng nhập về `https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback` hoặc một địa chỉ `localhost`. Client khác dùng địa chỉ nhận mã khác (ví dụ ChatGPT) thì phải thêm địa chỉ đó vào `allowedRedirect()` trong `src/auth.ts`.

### Client MCP khác

Client nào hỗ trợ Streamable HTTP và OAuth (đăng ký client động + PKCE), đồng thời nhận mã qua `localhost`, đều nối được theo cách như Claude Code. Chưa thử client nào khác.

## 4. Quản lý người dùng

- **Đăng xuất một người, thu hồi quyền:** thu hồi API key của họ trong Odoo. Lần gọi sau Odoo từ chối, và người đó phải đăng nhập lại bằng key mới. Để xóa hẳn key khỏi store, gọi `store.forget(login)` (chưa có lệnh dòng lệnh; tạm dừng server, xóa mục `keys.<login>` và các token có `login` đó trong `store.json`, rồi chạy lại).
- **Đăng nhập lại với key mới:** key mới thay key cũ. Các phiên đang mở bằng key cũ tự đóng, và client mở phiên mới.
- **Phiên bỏ dở:** đóng sau 30 phút không có yêu cầu nào.
- **Đăng nhập sai nhiều lần:** sau 10 lần sai trong 15 phút từ cùng một địa chỉ, `/login` khóa địa chỉ đó 15 phút.
- **Audit:** như bản stdio, mỗi lần `execute` ghi một dòng vào `ODOO_MCP_LOG`; lệnh ghi có thêm dòng `before-run` khi người dùng đồng ý.

## Sự cố thường gặp

| Hiện tượng | Nguyên nhân thường gặp |
|---|---|
| Client báo không tìm thấy metadata, hoặc đăng nhập xong vẫn 401 | `ODOO_MCP_PUBLIC_URL` khác địa chỉ client đang gọi (ví dụ đường hầm đã đổi URL). Sửa biến, chạy lại server. |
| Trang đăng nhập báo "Odoo không chấp nhận" | Sai login hoặc API key, key đã bị thu hồi, hoặc sai `ODOO_DB`. |
| "Phiên đăng nhập đã hết hạn" | Trang đăng nhập để quá 15 phút. Bấm kết nối lại từ client. |
| `/register` trả 400 "redirect_uri not allowed" | Client dùng địa chỉ nhận mã ngoài danh sách cho phép (xem mục Claude web ở trên). |
| Hộp xác nhận không hiện, lệnh ghi treo đến hết giờ | Proxy giữ kênh SSE. Server đã gửi hộp trên luồng trả lời của chính lệnh gọi (`relatedRequestId`); nếu vẫn treo, kiểm tra proxy có bật buffering không. |
| Sau khi khởi động lại server, client báo lỗi phiên một lần | Phiên nằm trong bộ nhớ nên mất khi khởi động lại. Client tự mở phiên mới; token vẫn dùng được vì nằm trong store. |
