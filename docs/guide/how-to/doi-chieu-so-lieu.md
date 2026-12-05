# Đối chiếu một con số AI đưa ra

Server luôn đọc đúng những gì Odoo trả về. Phần dễ sai là cách AI **hiểu câu hỏi**: ngày đặt hàng hay ngày tạo, đơn đã xác nhận hay mọi đơn, tồn thực tế hay tồn dự báo. Bài này giúp nhân viên tự kiểm trong vài phút.

## 1. Đọc dòng "Cách tính"

Mỗi câu trả lời có số liệu phải kèm dòng "Cách tính". Nếu thiếu, hỏi lại: "Bạn tính thế nào?". Đọc kỹ 4 điểm:

| Điểm | Câu hỏi tự đặt | Ví dụ hay nhầm |
|---|---|---|
| Model | Đúng loại chứng từ chưa? | Đơn bán (`sale.order`) hay hóa đơn (`account.move`) |
| Trạng thái | Có tính đơn nháp, đơn hủy không? | "Doanh số" mà gồm cả báo giá |
| Ngày | Ngày nào, theo giờ nào? | `create_date` (ngày tạo) thay vì `date_order` (ngày đặt) |
| Bị cắt | Có ghi "bị cắt" hay `truncated` không? | Tổng cộng trên 80 dòng đầu thay vì toàn bộ |

## 2. Xem các truy vấn đã chạy

Trong Claude Desktop, bấm vào khung tool `execute` để mở kết quả. Phần `queries` liệt kê từng lần gọi Odoo:

```json
{ "model": "sale.order", "method": "read_group",
  "domain": [["state", "=", "sale"], ["date_order", ">=", "2026-11-30 17:00:00"], ["date_order", "<", "2026-12-04 17:00:00"]],
  "groupby": ["partner_id"], "rows": 3 }
```

Ngày giờ trong domain là giờ UTC. Với múi giờ Việt Nam (UTC+7), `2026-11-30 17:00:00` UTC là 00:00 ngày 01/12 giờ Việt Nam. Vậy truy vấn trên tính từ đầu tháng 12 theo giờ Việt Nam là đúng.

Nếu có `"truncated": true`, con số tổng có thể thiếu. Yêu cầu AI tính lại bằng `read_group` hoặc `search_count`.

## 3. Mở màn hình Odoo tương ứng

Dựng lại cùng điều kiện trên giao diện Odoo, bằng chính tài khoản của nhân viên:

| Câu hỏi | Màn hình Odoo |
|---|---|
| Doanh số theo khách, theo tháng | Sales → Reporting → Sales (Bán hàng → Báo cáo → Bán hàng), dạng bảng pivot |
| Hóa đơn quá hạn, công nợ | Danh sách hóa đơn khách hàng, bộ lọc **Overdue** (Quá hạn), nhóm theo khách. Bản Enterprise có thêm báo cáo Tuổi nợ phải thu |
| Đơn mua chưa nhận đủ | Purchase → Orders (Mua hàng → Đơn mua), lọc theo trạng thái nhận hàng |
| Hàng dưới mức tối thiểu | Inventory → Operations → Replenishment (Kho → Vận hành → Bổ sung hàng) |

Hai bên phải cùng một người dùng và cùng công ty đang chọn. Nhân viên thuộc nhiều công ty thì trợ lý mặc định đọc **mọi công ty** mà người đó được phép, còn giao diện Odoo có thể chỉ đang bật một công ty.

## 4. Khi số lệch

1. **Lệch do cách hiểu:** nói rõ với AI, ví dụ "tính theo ngày đặt hàng, chỉ đơn đã xác nhận". Lần sau nên hỏi rõ ngay từ đầu.
2. **Lệch do công ty:** hỏi lại kèm tên công ty, hoặc chọn đúng các công ty trên giao diện Odoo.
3. **Lệch do tiền tệ:** đơn ở nhiều loại tiền không cộng thẳng được. Yêu cầu AI tách theo loại tiền.
4. **Vẫn lệch:** chụp câu trả lời cùng phần `queries` gửi IT. IT có thể chạy lại đúng truy vấn đó để tìm nguyên nhân.

## Ví dụ từ lúc nghiệm thu

Câu "Sản phẩm nào tồn kho dưới mức tối thiểu?" được AI trả lời bằng cách so **tồn thực tế** với mức tối thiểu, và có nói rõ trong dòng "Cách tính". Màn hình Bổ sung hàng của Odoo lại dùng **tồn dự báo**, nên ra danh sách khác. Cả hai đều đúng theo cách tính của mình. Muốn khớp với Odoo thì hỏi: "dưới mức tối thiểu theo tồn dự báo".
