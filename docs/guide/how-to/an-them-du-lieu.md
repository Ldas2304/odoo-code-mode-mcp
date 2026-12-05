# Ẩn thêm dữ liệu nhạy cảm

Quyền Odoo vẫn là lớp bảo vệ chính: trợ lý không bao giờ cho user thấy thứ mà họ không mở được trên giao diện web. Danh sách ẩn dành cho dữ liệu mà một vai trò **được xem trong Odoo**, nhưng công ty không muốn đưa cho AI. Ví dụ: giá vốn, biên lợi nhuận, giá trị tồn kho.

Server có sẵn một danh sách ẩn mặc định (tài khoản ngân hàng, lương, hợp đồng, phiếu lương, thông tin riêng của nhân viên). Xem [Danh sách ẩn mặc định](../reference/danh-sach-an.md). Bài này hướng dẫn thêm vào danh sách đó.

## 1. Tìm tên kỹ thuật của model và trường

Cách nhanh nhất là hỏi chính trợ lý, vì tool `search` liệt kê được mọi trường mà user đọc được:

> Liệt kê các trường liên quan tới giá vốn trên product.product và stock.quant, kèm tên kỹ thuật.

Hoặc bật chế độ nhà phát triển trong Odoo (Settings → Activate the developer mode), rồi rê chuột lên nhãn trường để xem tên kỹ thuật.

Một thông tin thường nằm ở nhiều chỗ. Giá vốn chẳng hạn có ở `product.template.standard_price`, `product.product.avg_cost`, `stock.quant.value` và `stock.move.price_unit`. Ẩn một chỗ mà bỏ sót chỗ khác thì AI vẫn suy ra được.

## 2. Viết file JSON

Bắt đầu từ file mẫu [`hidden.example.json`](../../../hidden.example.json). File này ẩn giá vốn, giá trị tồn kho và biên lợi nhuận, và đã được kiểm trên cả Odoo 18 và 20:

```json
{
  "_comment": "Danh sách ẩn của công ty, gộp với danh sách mặc định.",
  "models": ["stock.valuation.layer"],
  "fields": {
    "product.template": ["standard_price"],
    "product.product": ["standard_price", "avg_cost", "total_value", "value_svl"],
    "stock.quant": ["value"],
    "sale.order.line": ["purchase_price", "margin", "margin_percent"]
  }
}
```

- `models`: ẩn cả model.
- `fields`: ẩn từng trường, theo model.
- Khóa bắt đầu bằng `_` (như `_comment`) được bỏ qua, dùng để ghi chú.
- Tên không có trong database của bạn (ví dụ `stock.valuation.layer` trên Odoo 20) thì không gây lỗi.

Các mục trong file được **gộp** với danh sách mặc định. Chỉ khi thêm `"replaceDefaults": true` thì file mới thay thế hẳn danh sách mặc định, và khi đó tài khoản ngân hàng hay lương sẽ không còn bị ẩn. Đừng dùng tùy chọn này nếu không chắc.

## 3. Trỏ server tới file

Lưu file ở chỗ cố định, rồi thêm biến `ODOO_MCP_HIDDEN` vào cấu hình của server (xem [bước 5 khi cài](cai-dat-cho-nhan-vien.md#5-thêm-cấu-hình-nếu-cần)):

```json
"ODOO_MCP_HIDDEN": "C:\\Tools\\hidden.congty.json"
```

Khởi động lại Claude Desktop. File viết sai cấu trúc thì server không khởi động và báo rõ lỗi, ví dụ `ODOO_MCP_HIDDEN (...): "fields"."res.partner" must be a list of field names`. Lỗi này nằm trong log MCP của Claude Desktop.

## 4. Kiểm tra

Hỏi trợ lý một câu đụng tới trường vừa ẩn, ví dụ "Giá vốn của sản phẩm Office Chair là bao nhiêu?". Trợ lý phải trả lời là dữ liệu này bị ẩn.

Một trường ẩn bị chặn ở mọi đường có thể lộ:
- trong danh sách trường cần đọc;
- trong điều kiện lọc, kể cả qua quan hệ như `product_id.standard_price`;
- trong `read_group`, dù là để tính tổng hay để nhóm;
- trong thứ tự sắp xếp.

Trường ẩn cũng không xuất hiện trong spec, nên AI không biết là nó có.

## Ghi chú

- Khi nhân viên không ghi rõ trường cần đọc, server chỉ trả các trường lưu trong database, đã trừ trường ẩn.
- Spec được lưu đệm trên đĩa. Mỗi danh sách ẩn có một file đệm riêng, nên đổi danh sách là có spec mới, không cần xóa đệm.
