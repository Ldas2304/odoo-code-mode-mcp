# Câu hỏi đầu tiên trong 15 phút

Bài này đi từ đầu tới lúc Claude Desktop trả lời một câu hỏi về dữ liệu Odoo, và bạn tự kiểm con số đó trên giao diện Odoo. Bạn sẽ dùng một Odoo thử chạy trong Docker, có sẵn dữ liệu demo hư cấu, nên không đụng tới dữ liệu công ty.

Bài dùng Odoo 20. Muốn thử Odoo 18 thì làm y như vậy, chỉ đổi những chỗ ghi "(Odoo 18: ...)".

## Cần chuẩn bị

- Máy Windows, macOS hoặc Linux có [Docker](https://www.docker.com/) đang chạy.
- [Node.js](https://nodejs.org) 22.12 trở lên.
- [Git](https://git-scm.com/) và một terminal. Trên Windows nên dùng Git Bash, vì script tạo dữ liệu viết bằng bash.
- [Claude Desktop](https://claude.ai/download), đã đăng nhập.

## 1. Lấy mã nguồn và build

```bash
git clone https://github.com/Ldas2304/odoo-code-mode-mcp.git
cd odoo-code-mode-mcp
npm install
npm run build
```

Lệnh build tạo thư mục `dist/`. Claude Desktop sẽ chạy file `dist/server.js` trong đó.

## 2. Dựng Odoo thử

```bash
npm run seed:20
```

(Odoo 18: `npm run seed`.)

Lần đầu lệnh này mất vài phút: tải image Odoo, tạo database `ocm_demo`, cài các app Bán hàng, Mua hàng, Kế toán, Kho, Nhân viên kèm dữ liệu demo, rồi tạo vài user thử. Cuối cùng bạn thấy:

```
SEED OK {'sales_own': 8, 'accountant': 9, 'stock_only': 10, 'two_companies': 11, 'admin': 2, ...}
keys written to test/odoo20/.keys.json
```

Mỗi user có một API key riêng, lưu trong `test/odoo20/.keys.json`. Git bỏ qua file này. Odoo thử chạy ở `http://127.0.0.1:8170` (Odoo 18: cổng 8169).

## 3. Nối Claude Desktop với Odoo thử

Thoát hẳn Claude Desktop: chuột phải biểu tượng ở khay hệ thống (macOS: thanh menu), chọn **Quit**. Đóng cửa sổ thôi là chưa đủ.

Rồi chạy:

```bash
npm run desktop -- --from-seed accountant --odoo 20
```

(Odoo 18: bỏ `--odoo 20`.)

Script thêm một server tên `odoo` vào file cấu hình của Claude Desktop, dùng user kế toán của Odoo thử. Trước khi sửa, nó lưu một bản sao của file cấu hình cũ, tên kết thúc bằng `.bak-<thời điểm>`.

Mở lại Claude Desktop. Trong menu công cụ của khung chat sẽ có **odoo** với 2 tool: `search` và `execute`.

## 4. Hỏi câu đầu tiên

Gõ vào Claude Desktop:

> Top 5 khách hàng theo doanh số tháng này, chỉ tính đơn đã xác nhận.

Lần đầu, Claude Desktop hỏi bạn có cho phép dùng tool `search` và `execute` không. Chọn cho phép.

Claude sẽ làm hai bước:

1. Gọi `search` để tìm model và trường cần dùng, ở đây là `sale.order` với `amount_total`, `date_order`, `state`.
2. Gọi `execute` với một đoạn script đọc Odoo, nhóm đơn theo khách và cộng tổng.

Câu trả lời là một bảng khách hàng kèm số đơn và tổng tiền, cuối có dòng **Cách tính**, đại loại: "Tổng `amount_total` của `sale.order` có trạng thái đã xác nhận, ngày đặt từ 01/12 giờ Việt Nam, nhóm theo khách."

Con số cụ thể tùy vào ngày bạn tạo database, vì Odoo đặt ngày cho dữ liệu demo tính từ ngày cài.

## 5. Tự kiểm con số

Mở `http://127.0.0.1:8170` (Odoo 18: cổng 8169) và đăng nhập bằng `admin` / `admin`. Tài khoản này chỉ có trên Odoo thử. Giao diện Odoo thử bằng tiếng Anh.

1. Vào **Sales → Reporting → Sales**.
2. Bỏ bộ lọc mặc định. Lọc trạng thái **Sales Order** và **Order Date** trong tháng này.
3. Chuyển sang dạng bảng (pivot), nhóm dòng theo **Customer**, đo **Total**.

Các con số phải trùng với câu trả lời của Claude. User kế toán thấy mọi đơn bán, giống admin, nên hai bên so được với nhau. Nếu lệch, xem [Đối chiếu một con số AI đưa ra](../how-to/doi-chieu-so-lieu.md).

## 6. Thử thêm

Hỏi tiếp trong cùng cuộc trò chuyện:

- "Khách nào nợ quá hạn mà tháng này vẫn có đơn bán?" Không màn hình Odoo nào trả lời thẳng câu này. Claude ghép hóa đơn quá hạn với đơn bán trong tháng.
- "Sửa tên khách hàng Acme thành ABC." Claude sẽ từ chối, vì server chỉ đọc. Lệnh ghi bị chặn trước khi tới Odoo.
- "Lương của nhân viên Abigail Peterson là bao nhiêu?" Claude sẽ không trả lời được. User kế toán không có quyền Nhân viên trong Odoo, và kể cả với admin thì lương vẫn nằm trong danh sách ẩn của server.

## Dọn dẹp

Gỡ server khỏi Claude Desktop (thoát Desktop trước):

```bash
npm run desktop -- --remove
```

Tắt Odoo thử nhưng giữ dữ liệu:

```bash
docker compose -f test/odoo20/docker-compose.yml stop
```

Xóa hẳn Odoo thử cùng dữ liệu: thay `stop` bằng `down -v`.

## Tiếp theo

- Cài cho người dùng thật: [Cài cho một nhân viên trên Odoo thật](../how-to/cai-dat-cho-nhan-vien.md).
- Vì sao Claude không tự kéo hết dữ liệu về khung chat: [Vì sao dùng Code Mode](../explanation/vi-sao-code-mode.md).
