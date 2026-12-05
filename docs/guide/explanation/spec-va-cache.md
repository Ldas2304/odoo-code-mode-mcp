# Spec và bộ nhớ đệm

## Spec là gì

Spec là bản mô tả mọi model và trường mà user đọc được: tên kỹ thuật, nhãn, kiểu, quan hệ, các giá trị lựa chọn, có lưu trong database không, hàm tổng mặc định. Tool `search` cho AI lọc spec để tìm đúng tên trước khi viết script.

Spec **không chứa dữ liệu**, chỉ có tên model và tên trường.

Server dựng spec theo quyền của từng user:

1. Gọi `ir.model.get_available_models`. Hàm này của giao diện web trả các model user có quyền đọc. User thường không đọc được bảng `ir.model`, nên không lấy từ đó được.
2. Với mỗi model, gọi `fields_get`. Odoo đã bỏ các trường user không được xem.
3. Bỏ model và trường trong danh sách ẩn, và các trường quan hệ trỏ tới model bị ẩn.

## Vì sao cần bộ nhớ đệm

Dựng spec tốn một lần `fields_get` cho mỗi model. Trên database thử có khoảng 170 model, việc này mất 2 tới 4 giây. Nếu dựng lúc người dùng hỏi câu đầu, câu đó sẽ chậm.

Server làm 3 việc:

- **Dựng ngay lúc khởi động**, không chờ câu hỏi đầu.
- **Lưu spec ra đĩa** (`~/.odoo-code-mode-mcp/spec-cache`). Lần sau mở Claude Desktop, server đọc file này và câu đầu tiên chỉ mất khoảng 0,1 giây. Sau đó server dựng lại spec ngầm.
- **Làm mới ngầm** khi spec cũ hơn 60 phút (`ODOO_MCP_SPEC_TTL_MIN`), hoặc khi script gọi một model không có trong spec, ví dụ app vừa được cài. Trong lúc làm mới, spec cũ vẫn trả lời. Làm mới lỗi thì giữ spec cũ.

Mỗi tổ hợp địa chỉ Odoo, database, login và danh sách ẩn có file đệm riêng. File cũng ghi phiên bản Odoo và định dạng spec. Một trong hai thay đổi thì file bị bỏ qua và spec được dựng lại.

## Spec cũ có nguy hiểm không

Không. Spec chỉ giúp AI tìm tên. Mọi lần đọc thật vẫn đi qua Odoo với quyền hiện tại của user. Nếu user vừa mất quyền một model mà spec cũ vẫn còn model đó, Odoo sẽ trả `AccessError` khi đọc.

Riêng danh sách ẩn thì server kiểm trên chính danh sách đang cấu hình, không dựa vào spec. Đổi danh sách ẩn là có hiệu lực ngay khi khởi động lại.

## Tắt bộ nhớ đệm

Đặt `ODOO_MCP_SPEC_CACHE=off`. Server vẫn dựng spec lúc khởi động, chỉ không lưu ra đĩa.
