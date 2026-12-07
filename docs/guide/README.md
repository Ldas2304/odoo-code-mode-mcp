# Tài liệu Odoo Code Mode MCP

Odoo Code Mode MCP là trợ lý tra cứu cho Odoo 18 và Odoo 20. Người dùng hỏi Claude bằng lời thường. Claude viết một đoạn JavaScript ngắn, chạy trong sandbox trên máy người dùng, đọc Odoo bằng chính quyền của người đó, rồi trả lời kèm dòng "Cách tính" để tự đối chiếu.

Mặc định trợ lý chỉ đọc. Quản trị có thể cho phép thêm một số thao tác ghi, như duyệt đề nghị hay chuyển stage. Mỗi lần ghi, người dùng phải bấm đồng ý trong một hộp xác nhận thì thay đổi mới chạy.

Tài liệu chia làm 4 phần, theo nhu cầu của người đọc.

## Học cách dùng

- [Câu hỏi đầu tiên trong 15 phút](tutorial/cau-hoi-dau-tien.md): dựng một Odoo thử bằng Docker, nối với Claude Desktop, hỏi vài câu và đối chiếu số trên giao diện Odoo.

## Làm một việc cụ thể

- [Cài cho một nhân viên trên Odoo thật](how-to/cai-dat-cho-nhan-vien.md)
- [Nối MCP qua HTTP (server dùng chung, đăng nhập OAuth)](how-to/ket-noi-qua-http.md)
- [Cấp, đổi và thu hồi API key](how-to/quan-ly-api-key.md)
- [Ẩn thêm dữ liệu nhạy cảm](how-to/an-them-du-lieu.md)
- [Cho trợ lý duyệt đề nghị và chuyển stage](how-to/bat-ghi-co-xac-nhan.md)
- [Đối chiếu một con số AI đưa ra](how-to/doi-chieu-so-lieu.md)
- [Xử lý sự cố](how-to/xu-ly-su-co.md)

## Tra cứu

- [Hai tool `search` và `execute`](reference/tools.md)
- [API `odoo.*` trong script](reference/api-odoo.md)
- [Biến môi trường và giới hạn](reference/cau-hinh.md)
- [Danh sách ẩn mặc định](reference/danh-sach-an.md)
- [Các loại lỗi](reference/loi.md)

## Hiểu cách nó chạy

- [Vì sao dùng Code Mode](explanation/vi-sao-code-mode.md)
- [Luồng đăng nhập và gọi công cụ qua HTTP](explanation/luong-http-oauth.md)
- [Các lớp bảo vệ, và điều chúng không bảo vệ](explanation/bao-mat.md)
- [Odoo 18 và Odoo 20 khác nhau ở đâu](explanation/odoo-18-va-20.md)
- [Múi giờ](explanation/mui-gio.md)
- [Spec và bộ nhớ đệm](explanation/spec-va-cache.md)

Tài liệu kỹ thuật cho người phát triển nằm ở [README của repo](../../README.md), [yêu cầu và nghiệm thu](../requirements/) và [context brief](../context-brief.md) (hành vi Odoo mà code dựa vào, có dẫn dòng mã nguồn).
