# Các lớp bảo vệ, và điều chúng không bảo vệ

Bài này dành cho người quyết định có cho dùng trợ lý hay không. Bài liệt kê từng lớp bảo vệ, lớp đó chặn được gì, và quan trọng hơn là những gì không lớp nào chặn.

## Các lớp, từ trong ra ngoài

### 1. Quyền của chính user trong Odoo

Mọi lời gọi chạy bằng API key của user, nên Odoo áp đúng nhóm quyền và record rule như trên giao diện web. Server không dùng `sudo`. Nhân viên bán hàng chỉ thấy đơn của mình thì trợ lý cũng chỉ thấy chừng đó.

Đây là lớp chính. Trợ lý không bao giờ cho user thấy thứ mà họ không mở được trên web.

### 2. Chỉ 7 method đọc

Script chỉ đọc được bằng `search`, `search_read`, `search_count`, `read`, `read_group`, `fields_get`, `name_search`. Method khác bị chặn trước khi gửi, kể cả những method trông như đọc mà thật ra có ghi. Ví dụ `default_get`: giá trị mặc định của số lô hàng lấy số từ bộ đếm, nên gọi nó là bộ đếm tăng.

### 2b. Ghi chỉ qua allowlist và hộp xác nhận

Mặc định không có ghi. Khi quản trị khai file `ODOO_MCP_WRITES`, script được đề xuất đúng những gì file cho phép: trường nào được `write`, method nào được gọi, và method đó nhận tham số nào. Phải khóa cả tham số vì có method ghi mọi thứ được truyền vào: `crm.lead.action_set_lost(**values)` sẽ ghi bất kỳ trường nào nếu không chặn, nên file mẫu chỉ cho `lost_reason_id`. Method riêng (bắt đầu bằng `_`) và `create`, `copy`, `unlink`, `write`, `sudo`, `with_user` không khai được.

Đề xuất không chạy ngay. Script xong, server tự đọc tên bản ghi và giá trị cũ từ Odoo bằng quyền của người dùng, rồi nhờ client hiện **một hộp xác nhận** (MCP elicitation). Hộp này do client hiện thẳng cho người, AI không bấm thay được. Không có tool nào khác để xác nhận. Cách "AI gọi tool `confirm` kèm mã" đã bị loại từ đầu, vì AI đọc được mã trong kết quả tool và tự confirm được. Client không hiện được hộp (như Claude Desktop hiện nay) thì không ghi được gì. Key chỉ đọc của Odoo 20 cũng tắt ghi.

Người dùng đồng ý thì từng thay đổi chạy bằng key của họ, nên Odoo vẫn kiểm quyền như trên web (lớp 1). Ví dụ người không đến lượt duyệt thì Odoo báo lỗi, và các thay đổi sau trong cùng lô không chạy. Mỗi bản ghi được đổi có một ghi chú "thực hiện qua trợ lý AI" trong chatter.

### 3. Key chỉ đọc (Odoo 20)

Odoo 20 có loại API key chỉ đọc. Odoo chạy mọi lệnh của key này trên kết nối database chỉ đọc, nên kể cả khi server có lỗi chưa ai biết, Odoo vẫn không ghi gì. Server nhận cả key thường. Lớp này chỉ có khi user dùng key chỉ đọc, hoặc khi công ty bật `ODOO_MCP_REQUIRE_RO_KEY=1` để bắt buộc. Odoo 18 không có loại key này, nên trên 18 chỉ có lớp 2.

### 4. Danh sách ẩn

Có những thứ một vai trò được xem trong Odoo, nhưng công ty không muốn đưa cho AI: lương, tài khoản ngân hàng, giấy tờ cá nhân, giá vốn. Danh sách ẩn bỏ chúng khỏi spec và chặn mọi đường đọc: danh sách trường, domain (kể cả đi qua quan hệ), tổng và nhóm của `read_group`, thứ tự sắp xếp. Xem [Danh sách ẩn mặc định](../reference/danh-sach-an.md).

### 5. Sandbox

Script của AI chạy trong QuickJS (WebAssembly) trong một luồng riêng. Script không có mạng, file, `process` hay `require`. Mỗi lần chạy bị giới hạn 60 giây, 128 MB, 200 lần gọi Odoo, 10.000 dòng, 50 KB kết quả và 20 thay đổi. Hết giờ thì luồng bị dừng hẳn và các request Odoo còn treo bị hủy.

### 6. Giữ kín API key

Key chỉ nằm trong header hoặc thân request gửi Odoo. Key không có trong URL, kết quả tool, thông báo lỗi hay nhật ký. Server còn quét lần cuối mọi kết quả và che chuỗi key nếu lỡ có.

## Điều không lớp nào bảo vệ

- **Dữ liệu đi tới nhà cung cấp AI.** Kết quả truy vấn nằm trong cuộc trò chuyện, tức là được gửi tới Anthropic. Đây là chuyện chính sách, code không giải quyết được. Cần lãnh đạo hoặc IT đồng ý, và nên dùng gói Claude cho doanh nghiệp.
- **AI hiểu sai câu hỏi.** Server đọc đúng những gì Odoo trả, nhưng AI có thể chọn nhầm trường hay điều kiện, ví dụ ngày tạo thay vì ngày đặt. Dòng "Cách tính" và danh sách truy vấn là để bắt lỗi này. Nhân viên cần được dặn phải đọc chúng.
- **Key nằm trên máy nhân viên.** Claude Desktop lưu key dạng chữ thường trong file cấu hình. Ai đọc được file đó thì dùng được key, trong phạm vi quyền của nhân viên. Dùng key riêng cho trợ lý và thu hồi khi không dùng nữa.
- **Key thường.** Trên Odoo 18, và trên Odoo 20 khi user dùng key thường, key ghi được nếu dùng ở nơi khác. Server không gửi lệnh ghi, nhưng key thì không bị giới hạn.
- **Nhật ký chỉ ở máy từng người.** Không có nhật ký tập trung. Phía Odoo vẫn ghi theo từng user.
- **Danh sách ẩn chỉ tốt bằng người viết nó.** Một thông tin thường nằm ở nhiều trường. Ẩn `standard_price` mà quên `stock.quant.value` thì AI vẫn suy ra được giá vốn.
