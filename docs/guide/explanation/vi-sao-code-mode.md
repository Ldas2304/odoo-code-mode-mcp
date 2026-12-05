# Vì sao dùng Code Mode

## Cách thường gặp: mỗi thao tác một tool

Phần lớn MCP server cho Odoo đưa cho AI một loạt tool định sẵn: `search_partners`, `get_invoice`, `list_sale_orders`... Muốn trả lời "khách nào nợ quá hạn mà tháng này vẫn mua", AI phải gọi tool hóa đơn, nhận về từng dòng hóa đơn trong khung chat, gọi tiếp tool đơn bán, nhận thêm một loạt dòng, rồi tự ghép trong đầu.

Cách này có ba vấn đề:

- **Tốn token và chậm.** Mọi dòng dữ liệu đều đi qua cuộc trò chuyện, kể cả những dòng chỉ cần để cộng tổng.
- **Dễ sai.** Mô hình ngôn ngữ cộng trừ hàng trăm con số trong đầu không đáng tin bằng một vòng lặp.
- **Không đủ tool.** Odoo có hàng trăm model. Câu hỏi thì không biết trước, nên bộ tool định sẵn nào cũng sẽ thiếu.

## Code Mode: AI viết code, code đọc dữ liệu

Cloudflare gọi cách làm này là [Code Mode](https://blog.cloudflare.com/code-mode-mcp/). Thay vì gọi nhiều tool, AI viết một đoạn code ngắn, và đoạn code đó gọi API. Server này chỉ có 2 tool:

1. **`search`**: AI viết JavaScript để lọc **spec**, tức danh sách mọi model và trường mà user đọc được. Bước này để tìm tên đúng, ví dụ `sale.order.date_order` hay `account.move.amount_residual`.
2. **`execute`**: AI viết JavaScript đọc Odoo qua đối tượng `odoo`, rồi tự nhóm, lọc, ghép, cộng ngay trong script. Chỉ kết quả cuối cùng, thường là vài dòng, quay về cuộc trò chuyện.

Câu "nợ quá hạn mà vẫn mua" thành một script gọi `readGroup` hai lần, lấy giao của hai danh sách khách, và trả về đúng danh sách đó. Dữ liệu thô nằm lại trong sandbox.

Khi đo lúc nghiệm thu, server chỉ thêm khoảng 2.000 token cho một câu hỏi thông thường. Sáu câu hỏi mẫu trên Odoo 20 hết 4 lượt và 0,12 USD.

## Đổi lại phải có gì

Cho AI viết code thì phải có chỗ chạy code an toàn, và phải kiểm được AI đã tính thế nào:

- Code chạy trong **sandbox QuickJS**, không có mạng hay file, có giới hạn thời gian, bộ nhớ, số lần gọi và số dòng. Xem [Các lớp bảo vệ](bao-mat.md).
- Đối tượng `odoo` chỉ có **7 method đọc**. Không có cách nào gọi `write` hay một nút bấm.
- Kết quả nào cũng kèm **danh sách truy vấn** đã chạy, và AI được dặn phải viết dòng "Cách tính". Người dùng đối chiếu được với màn hình Odoo. Xem [Đối chiếu một con số](../how-to/doi-chieu-so-lieu.md).

## Vì sao chỉ đọc

Một trợ lý tra cứu có ích ngay mà rủi ro thấp. Cho AI ghi vào Odoo thì cần cơ chế người dùng xác nhận từng lệnh ghi, mà không phải AI client nào cũng hỗ trợ. Nếu xác nhận bằng cách trả một mã cho AI rồi bảo AI gửi lại, thì AI tự gửi lại được, nên đó không phải xác nhận của người. Phần ghi vì vậy để ngoài phạm vi.
