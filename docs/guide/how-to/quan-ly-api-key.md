# Cấp, đổi và thu hồi API key

Server đăng nhập Odoo bằng API key của từng nhân viên, không dùng mật khẩu. Mỗi nhân viên tự tạo key trên tài khoản của mình. Odoo không cho người khác xem key, kể cả admin.

## Tạo key

1. Đăng nhập Odoo bằng tài khoản của nhân viên.
2. Bấm ảnh đại diện ở góc phải → **Preferences** (Tùy chọn) → tab **Account Security** (Bảo mật tài khoản).
3. Tạo key:
   - **Odoo 20:** bấm **Create Read-only API Key**. Key bắt đầu bằng `ro_`. Odoo chạy mọi lệnh của key này trên kết nối database chỉ đọc.
   - **Odoo 18:** bấm **New API Key**. Bản 18 không có key chỉ đọc, nên chỉ có server chặn lệnh ghi.
4. Odoo hỏi lại mật khẩu. Nhập mô tả dễ nhận ra, ví dụ "Claude - máy văn phòng", và chọn thời hạn.
5. Chép key ngay. Odoo chỉ hiện key một lần.

Thời hạn dài nhất tùy nhóm quyền của user, do Odoo quy định. Hết hạn thì server báo key bị từ chối: tạo key mới rồi cài lại.

## Dùng key đọc-ghi trên Odoo 20

Không nên. Nếu buộc phải dùng (ví dụ key cũ của một tích hợp khác), đặt biến `ODOO_MCP_ALLOW_RW_KEY=1`. Server vẫn chặn mọi lệnh ghi, nhưng mất lớp bảo vệ của chính Odoo.

Key tạo trước khi Odoo đổi định dạng key (không có `ro_` ở đầu và `_oak` ở cuối) thì server không biết là loại nào, nên vẫn nhận.

## Đổi key

1. Tạo key mới như trên.
2. Thoát Claude Desktop, chạy lại `npm run desktop -- --url ... --key <key mới>`, hoặc sửa `ODOO_API_KEY` trong file cấu hình.
3. Xóa key cũ trong Odoo.

## Thu hồi key

- **Nhân viên tự thu hồi:** Preferences → Account Security, bấm biểu tượng xóa cạnh key.
- **Nhân viên nghỉ việc:** lưu trữ (archive) user trong Odoo. Odoo chỉ nhận key của user còn hoạt động, nên mọi key của người đó hết dùng được ngay.

Key thu hồi rồi thì server báo lỗi đăng nhập ở lần gọi kế tiếp. Không cần làm gì trên máy nhân viên, nhưng nên gỡ server khỏi Claude Desktop cho gọn (`npm run desktop -- --remove`).
