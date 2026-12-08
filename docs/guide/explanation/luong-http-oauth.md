# Luồng đăng nhập và gọi công cụ qua HTTP

Trang này giải thích bản HTTP (`dist/http.js`) chạy thế nào, từ lúc client nối lần đầu đến lúc một thay đổi được ghi vào Odoo, và vì sao mỗi bước được làm như vậy. Cách cài đặt: xem [Nối MCP qua HTTP](../how-to/ket-noi-qua-http.md).

## Các bên

| Bên | Vai trò |
|---|---|
| **Client MCP** (Claude Code, Claude web…) | Gọi công cụ `search`/`execute`; tự đi luồng OAuth khi bị từ chối 401. |
| **Trình duyệt của người dùng** | Mở trang đăng nhập của server; người dùng nhập login + API key Odoo ở đây, client không bao giờ thấy key. |
| **Server** (`src/http.ts`, `src/auth.ts`) | Vừa là *authorization server* OAuth (cấp token) vừa là *resource server* MCP (nhận token, chạy công cụ). |
| **Odoo** | Kiểm tra key lúc đăng nhập, và thực thi mọi truy vấn bằng quyền của chính người đó. |

## Sơ đồ

```mermaid
sequenceDiagram
    autonumber
    participant C as Client MCP
    participant B as Trình duyệt
    participant S as Server HTTP
    participant O as Odoo

    C->>S: POST /mcp (chưa có token)
    S-->>C: 401 + WWW-Authenticate: resource_metadata=…/.well-known/oauth-protected-resource/mcp
    C->>S: GET /.well-known/oauth-protected-resource/mcp, rồi /.well-known/oauth-authorization-server
    S-->>C: địa chỉ /authorize, /token, /register; chỉ PKCE S256
    C->>S: POST /register (redirect_uris)
    S-->>C: client_id (chỉ nhận địa chỉ của Claude hoặc localhost)
    C->>B: mở /authorize?client_id&redirect_uri&code_challenge&state
    B->>S: GET /authorize
    S-->>B: trang đăng nhập (ghi rõ ai sẽ nhận quyền)
    B->>S: POST /login (login, API key)
    S->>O: kiểm tra phiên bản + xác thực bằng key
    O-->>S: hợp lệ
    S->>S: lưu key (AES-256-GCM), tạo code dùng 1 lần, hạn 5 phút
    S-->>B: 302 về redirect_uri?code&state
    B->>C: code + state
    C->>S: POST /token (code, code_verifier)
    S-->>C: access token (1 giờ) + refresh token (30 ngày)
    C->>S: POST /mcp initialize (Bearer token)
    S-->>C: mcp-session-id
    C->>S: tools/call execute (script)
    S->>O: đọc bằng key của người này
    S-->>C: hộp xác nhận (elicitation, trên luồng trả lời của lệnh gọi)
    C-->>S: người dùng đồng ý
    S->>O: ghi + ghi chú chatter
    S-->>C: kết quả; audit log thêm dòng
```

## Từng chặng

### 1–4. Khám phá: client tự tìm ra cách đăng nhập

Client chỉ được cho một URL `…/mcp`. Lần gọi đầu không có token, nên server trả **401** kèm header `WWW-Authenticate` trỏ tới *protected resource metadata* (RFC 9728). Từ đó client tìm tiếp *authorization server metadata* (RFC 8414): địa chỉ đăng ký, đăng nhập, lấy token, và phương thức PKCE được hỗ trợ (`S256`).

Nhờ vậy người dùng không phải cấu hình gì ngoài URL. Phần này do `mcpAuthRouter` của MCP SDK cung cấp, còn server chỉ khai báo `issuerUrl` (= `ODOO_MCP_PUBLIC_URL`) và `resourceServerUrl` (= `…/mcp`). Hai địa chỉ này phải đúng địa chỉ công khai: client dựa vào chúng để tìm nơi đăng nhập, và nếu sai thì client không đi tiếp được. Server không kiểm tra thêm tham số `resource` (RFC 8707) trong token: nó chỉ cấp token cho chính nó, và chỉ một resource là `/mcp`.

### 5–6. Đăng ký client động (DCR)

Client tự đăng ký (RFC 7591), gửi danh sách địa chỉ nhận mã (`redirect_uris`), và nhận một `client_id`. Không có client secret: client của Claude là *public client*, an toàn nhờ PKCE.

Vì `/register` mở cho cả internet, server có ba lớp giới hạn:
- Chỉ nhận địa chỉ `https://claude.ai|claude.com/api/mcp/auth_callback` hoặc `http://localhost…` (`allowedRedirect`). Lý do: xem S-01 bên dưới.
- SDK giới hạn 20 lần đăng ký mỗi giờ cho mỗi địa chỉ.
- Client không còn token nào bị xóa sau 1 ngày, và store giữ tối đa 200 client.

### 7–14. Đăng nhập: key đi thẳng từ người dùng tới server

Client mở trình duyệt tới `/authorize` kèm `code_challenge`, tức sha256 của một chuỗi bí mật (`code_verifier`) chỉ client biết. Server hiện một form HTML đơn giản: không có script, không tải tài nguyên ngoài, và không cho nhúng vào trang khác (`X-Frame-Options: DENY`).

Người dùng nhập login + API key Odoo. Server **hỏi Odoo trước**: key sai thì trang báo lỗi của Odoo và không cấp gì. Key đúng thì:

- key được lưu **mã hóa** (AES-256-GCM, khóa sinh từ `ODOO_MCP_HTTP_SECRET` bằng scrypt, IV ngẫu nhiên cho mỗi lần lưu);
- server tạo một **code** ngẫu nhiên, gắn với client, `redirect_uri`, `code_challenge`; code dùng một lần, hết hạn sau 5 phút;
- trình duyệt được chuyển về `redirect_uri?code=…&state=…`. `state` do client đặt, giúp client chắc rằng câu trả lời thuộc đúng lần đăng nhập nó đã mở.

Điểm then chốt: **client (và AI) không bao giờ thấy API key**. Nó chỉ nhận code rồi token, và token chỉ dùng được với server này.

### 15–16. Đổi code lấy token (PKCE)

Client gửi code cùng `code_verifier`. Server tính sha256 của verifier, so với `code_challenge` đã lưu. Kẻ nào chặn được code mà không có verifier thì không đổi được token.

Server cấp:
- **access token** hạn 1 giờ, dùng cho `/mcp`;
- **refresh token** hạn 30 ngày, dùng để xin access token mới. Mỗi lần dùng, refresh token cũ bị hủy và một cái mới được cấp (*rotation*): token bị lộ chỉ dùng được một lần. Nếu kẻ khác dùng trước, client thật bị từ chối ở lần làm mới kế tiếp và phải đăng nhập lại, nên người dùng nhận ra sự cố. Server chưa tự hủy cả chuỗi token khi phát hiện một refresh token bị dùng lại.

Store chỉ lưu **sha256 của token**, không lưu token. Lộ file store cũng không dùng lại được token.

### 17–18. Phiên MCP gắn với một người

Mỗi yêu cầu `/mcp` đi qua `requireBearerAuth`: token phải còn hạn và người đó còn key trong store. Token cho biết *login*, và server dùng **một CodeModeCore cho mỗi login**, chạy bằng key của chính người đó. Vì vậy quyền Odoo (record rule, nhóm, công ty) áp dụng y như khi họ dùng giao diện web.

Phiên (`mcp-session-id`) ghi nhớ login và key lúc mở:
- dùng token của người khác trên phiên này → **403**;
- người đó đăng nhập lại bằng key khác → phiên cũ đóng (**404**), client mở phiên mới bằng key mới;
- không có yêu cầu nào hơn 30 phút → phiên bị dọn ở lượt quét kế tiếp (5 phút một lần).

### 19–25. Gọi công cụ và hộp xác nhận

Phần này giống bản stdio: script chạy trong sandbox, đọc Odoo bằng key của người dùng, và các lệnh `odoo.write`/`odoo.action` chỉ được **xếp hàng**. Hết script, server gửi một yêu cầu *elicitation* (hộp xác nhận) cho client. Chỉ khi người dùng đồng ý, thay đổi mới chạy, kèm ghi chú chatter và dòng audit.

Riêng qua HTTP có một chi tiết: hộp xác nhận là yêu cầu **từ server tới client**. Nếu không chỉ định, SDK gửi nó trên kênh SSE chung (GET `/mcp`), và các proxy như Cloudflare có thể giữ kênh này lại, làm hộp không bao giờ tới. Server truyền `relatedRequestId` để hộp đi trên **luồng trả lời của chính lệnh gọi công cụ**, luồng mà proxy đang chuyển tiếp.

Client không hỗ trợ hộp xác nhận thì không có thay đổi nào chạy (BR-20); phần đọc vẫn trả về bình thường.

## Các lỗ hổng đã xem xét và cách chặn

Review bảo mật ngày 07/12/2026 tìm ra 4 điểm, đều đã sửa và có UT (`test/unit/http.test.ts`):

| | Tấn công | Cách chặn |
|---|---|---|
| S-01 | **Lừa đăng nhập.** Kẻ xấu đăng ký client với địa chỉ nhận mã của họ, mở `/authorize`, rồi gửi link cho nạn nhân. Nạn nhân thấy trang đăng nhập *thật* của server, nhập key, và code đi về kẻ xấu. Kẻ xấu có verifier của chính họ nên đổi được token, dùng Odoo bằng quyền nạn nhân. | Chỉ nhận địa chỉ của Claude hoặc localhost (kiểm ở `/register` và `/authorize`). Trang ghi rõ ai nhận quyền và cảnh báo khi link do người khác gửi. Cấm nhúng trang. |
| S-02 | Thử key liên tục qua `/login`; mỗi lần thử làm server gọi Odoo. | 10 lần sai mỗi 15 phút cho mỗi địa chỉ. |
| S-03 | Đăng ký client hàng loạt làm store phình mãi. | Xóa client không dùng, trần 200. |
| S-04 | Phiên mở trước khi đổi key vẫn chạy bằng key cũ; phiên bỏ dở chiếm bộ nhớ. | Phiên gắn với key; đóng khi key đổi hoặc sau 30 phút không dùng. |

Những gì review xác nhận là ổn: trang đăng nhập escape mọi giá trị; code dùng một lần, gắn với client và PKCE; token lưu dạng băm và kiểm hạn; IV của AES-GCM luôn mới; store ghi kiểu atomic với quyền 600; key không xuất hiện trong URL, log hay thông báo lỗi.

## Hỏi – đáp (các câu hay bị hỏi lại)

**Không có client secret thì lấy gì bảo đảm code không bị kẻ khác dùng?**
PKCE. Client của Claude là *public client*: mã của nó chạy trên máy người dùng hoặc trong trình duyệt, nên không giữ bí mật được. Thay vào đó, mỗi lần đăng nhập client tự sinh một `code_verifier` và chỉ gửi bản băm của nó (`code_challenge`) lúc mở `/authorize`. Lúc đổi code ở `/token`, client phải đưa verifier gốc; SDK băm lại và so (`challengeForAuthorizationCode` trong `src/auth.ts`). Chặn được code mà không có verifier thì vô dụng.

**Token được kiểm tra ở đâu?**
Mỗi yêu cầu `/mcp` đi qua middleware `requireBearerAuth` trước khi tới phần MCP (`src/http.ts`). Middleware gọi `verifyAccessToken` (`src/auth.ts`): băm token, tìm trong store, kiểm hạn, và kiểm người đó còn key. Thiếu một điều kiện là 401.

**`state` bảo vệ gì, ai kiểm?**
Server chỉ trả `state` nguyên vẹn kèm code. Client là bên so nó với giá trị đã gửi lúc mở đăng nhập, để không nhận một callback không phải do mình khởi động (chống CSRF phía client).

**Refresh token bị dùng hai lần thì sao?**
Lần đầu: token cũ bị hủy, cấp token mới. Lần hai: bị từ chối. Server chưa hủy luôn token mới cấp (cả "chuỗi"), nên nếu kẻ xấu dùng trước, họ giữ được quyền tới khi token đó hết hạn; chủ thật chỉ thấy mình phải đăng nhập lại. Đây là điểm có thể làm thêm.

**Phiên MCP và token OAuth khác nhau thế nào?**
Token trả lời câu "ai đang gọi", và được kiểm ở *mọi* yêu cầu. Phiên (`mcp-session-id`) là trạng thái của một cuộc nói chuyện MCP (đã `initialize`, đang chờ hộp xác nhận nào…). Server buộc hai thứ khớp nhau: phiên ghi login và key lúc mở; token của người khác thì 403, key đổi thì phiên đóng.

**Vì sao hộp xác nhận phải đi trên luồng trả lời của lệnh gọi công cụ?**
Hộp xác nhận là yêu cầu từ server tới client. Nếu không gắn với lệnh gọi (`relatedRequestId`), SDK gửi nó trên kênh SSE dùng chung, và proxy có thể giữ kênh này lại, nên hộp không bao giờ tới. Gắn vào luồng trả lời của `tools/call` thì nó đi cùng đường với câu trả lời mà proxy đang chuyển tiếp. Client không hỗ trợ hộp xác nhận thì thay đổi không chạy (`src/writes.ts`, BR-20).

## Những gì luồng này không bảo vệ

- **Máy chủ bị chiếm**: ai đọc được cả `store.json` và `ODOO_MCP_HTTP_SECRET` thì có key của mọi người. Đặt server ở máy tin cậy, secret ngoài git.
- **Người dùng tự nhập key vào trang giả**: server không chặn được trang giả mạo ở địa chỉ khác. Hãy dặn người dùng chỉ nhập key khi chính họ vừa bấm kết nối, và kiểm tra địa chỉ trang.
- **Quyền Odoo quá rộng**: server không thu hẹp quyền Odoo, nó chỉ dùng đúng quyền đó. Danh sách ẩn và allowlist ghi vẫn là lớp chặn thêm, như bản stdio (xem [Các lớp bảo vệ](bao-mat.md)).
