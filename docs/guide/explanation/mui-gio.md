# Múi giờ

## Vấn đề

Odoo lưu mọi trường ngày giờ (`datetime`) theo giờ UTC. Giao diện web tự đổi sang múi giờ của user khi hiển thị, nhưng API thì trả nguyên giờ UTC.

Với người ở Việt Nam (UTC+7), "đơn đặt hôm nay" là đơn có `date_order` từ 17:00 UTC hôm qua tới 17:00 UTC hôm nay. Nếu lọc `date_order >= '2026-12-04 00:00:00'`, kết quả bỏ sót mọi đơn đặt từ 0 giờ tới 7 giờ sáng giờ Việt Nam.

Lúc nghiệm thu bản đầu, AI tự cộng trừ 7 tiếng và ra đúng. Nhưng tự cộng trừ thì dễ quên, và sai với múi giờ có giờ mùa hè như Paris hay New York.

## Cách server giải quyết

Script có sẵn các hàm `odoo.today()`, `odoo.addDays()`, `odoo.dayRange()`, `odoo.toLocal()`, `odoo.toUtc()` (xem [API](../reference/api-odoo.md#hàm-ngày-giờ)). Mô tả tool dặn AI dùng các hàm này và không tự cộng trừ giờ.

```js
const r = odoo.dayRange(odoo.today());   // hôm nay theo giờ của user
// r = { start: "2026-12-03 17:00:00", end: "2026-12-04 17:00:00" } với Asia/Ho_Chi_Minh
await odoo.searchCount('sale.order', [['date_order', '>=', r.start], ['date_order', '<', r.end]]);
```

Sandbox QuickJS không có dữ liệu múi giờ (không có `Intl`), nên không tự tính giờ địa phương được. Lúc khởi động, server (chạy trên Node, có đủ dữ liệu múi giờ) dựng một **bảng chuyển giờ** cho múi giờ của user, từ năm 1970 tới 5 năm sau, chính xác tới từng phút. Bảng này được đưa vào sandbox, và các hàm trên tra bảng để đổi giờ.

Bảng đi xa về quá khứ vì có múi giờ từng đổi. Việt Nam chẳng hạn dùng UTC+8 trước năm 1975.

## Những chỗ không cần đổi

- **Trường chỉ có ngày** (`date`, ví dụ `invoice_date`, `invoice_date_due`) không có múi giờ. So sánh thẳng với `odoo.today()`.
- **`read_group` nhóm theo ngày giờ** (`date_order:month`) đã nhóm theo múi giờ của user, vì server luôn gửi múi giờ của user trong context.

## User chưa đặt múi giờ

Nếu user chưa đặt múi giờ trong Odoo, hoặc đặt một tên Odoo không nhận ra, server dùng UTC. `odoo.user.tz` cho biết server đang dùng múi giờ nào.
