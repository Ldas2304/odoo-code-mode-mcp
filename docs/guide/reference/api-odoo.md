# API `odoo.*` trong script

Đối tượng `odoo` chỉ có trong tool `execute`. Các hàm đọc trả về promise, nên cần `await`. API giống nhau trên Odoo 18 và Odoo 20: tên tham số và dạng kết quả theo Odoo 18, server tự đổi cho Odoo 20 (xem [Odoo 18 và Odoo 20 khác nhau ở đâu](../explanation/odoo-18-va-20.md)).

## Hàm đọc

| Hàm | Method Odoo | Trả về |
|---|---|---|
| `odoo.searchRead(model, domain, { fields, limit, offset, order, context })` | `search_read` | Mảng bản ghi |
| `odoo.search(model, domain, { limit, offset, order, context })` | `search` | Mảng id |
| `odoo.searchCount(model, domain, { context })` | `search_count` | Số |
| `odoo.read(model, ids, fields, { context })` | `read` | Mảng bản ghi |
| `odoo.readGroup(model, domain, fields, groupby, { limit, offset, orderby, lazy, context })` | `read_group` | Mảng nhóm |
| `odoo.nameSearch(model, name, { args, operator, limit })` | `name_search` | Mảng `[id, tên]` |
| `odoo.fieldsGet(model, { allfields, attributes })` | `fields_get` | Đối tượng mô tả trường |
| `odoo.call(model, method, args, kwargs)` | một trong 7 method trên | Như method tương ứng |

`domain` là domain Odoo, ví dụ `[['state', '=', 'sale'], ['amount_total', '>', 1000]]`. Bỏ trống thì là `[]`.

Bỏ trống `fields` trong `searchRead` hay `read` thì server lấy mọi trường lưu trong database, trừ trường ẩn, trường nhị phân và trường HTML.

## Hàm ghi

Chỉ dùng được khi quản trị đã bật ghi (`spec.writes.enabled` là `true`), và chỉ với những gì `spec.writes` liệt kê.

| Hàm | Làm gì |
|---|---|
| `odoo.write(model, ids, { trường: giá_trị })` | Đề xuất đổi các trường được phép, ví dụ `odoo.write('crm.lead', [12], { stage_id: 3 })` |
| `odoo.action(model, method, ids, { tham_số: giá_trị })` | Đề xuất gọi một method được phép, ví dụ `odoo.action('mla.request', 'action_approval_reject', [11], { reason: 'Thiếu hóa đơn VAT' })` |

Hai hàm này **không ghi ngay**. Chúng kiểm tra lệnh (model, trường, method, tham số, kiểu giá trị) rồi xếp vào hàng chờ, và trả về `{ pending: true, command, changes }`. Lệnh sai thì lỗi ngay trong script (`WriteBlockedError`, `TypeError`, `HiddenError`). Script chạy xong, server hiện một hộp xác nhận cho người dùng. Kết quả ghi nằm ở mục `writes` của kết quả tool (xem [Hai tool](tools.md#kết-quả-ghi)), không nằm trong script.

Giá trị của trường many2one là id. Trường ngày giờ là chuỗi UTC (dùng `odoo.toUtc`). Chỉ ghi được trường đơn giản và many2one; one2many, many2many và trường nhị phân thì không.

## `readGroup`

```js
await odoo.readGroup('account.move',
  [['move_type', '=', 'out_invoice'], ['state', '=', 'posted']],
  ['amount_residual:sum', 'lon_nhat:max(amount_residual)'],
  ['partner_id', 'invoice_date:month'],
  { orderby: 'amount_residual desc', lazy: false });
```

| Tham số | Cách viết |
|---|---|
| `fields` | `'trường:hàm'` (ví dụ `amount_total:sum`), `'tên:hàm(trường)'` để đặt tên khác, hoặc `'trường'` để dùng hàm tổng mặc định (`aggregator` trong spec) |
| `groupby` | Tên trường, hoặc `'trường_ngày:mức'` với mức là `day`, `week`, `month`, `quarter`, `year`. Trường ngày không ghi mức thì nhóm theo tháng |
| `orderby` | Theo trường nhóm hoặc tên tổng, ví dụ `'amount_total desc'` |
| `lazy` | `true` (mặc định): chỉ nhóm theo trường đầu tiên. `false`: nhóm theo mọi trường |

Mỗi nhóm trả về:

| Khóa | Nội dung |
|---|---|
| tên trường nhóm | Giá trị nhóm. Many2one là `[id, tên]`; nhóm theo ngày là nhãn như `"December 2026"` |
| tên tổng | Giá trị tổng |
| `<trường đầu>_count` | Số bản ghi trong nhóm, khi `lazy` là `true` |
| `__count` | Số bản ghi trong nhóm, khi `lazy` là `false` |
| `__domain` | Domain chọn đúng các bản ghi của nhóm |
| `__context` | Khi `lazy` và có nhiều trường nhóm: các trường nhóm còn lại |

## Giới hạn mỗi lần gọi

`searchRead`, `search`, `readGroup`, `nameSearch` không ghi `limit` thì nhận tối đa **80** dòng. Ghi `limit` lớn hơn **500** thì bị hạ về 500. `read` nhận tối đa 500 id. Số dòng bằng giới hạn thì kết quả có `truncated: true`. Các giới hạn cho cả lần chạy ở [Biến môi trường và giới hạn](cau-hinh.md).

## `context`

Chỉ nhận 2 khóa:

- `allowed_company_ids`: một tập con không rỗng của `odoo.user.companies`, để thu hẹp công ty. Mặc định là mọi công ty user được phép.
- `active_test`: `false` để đọc cả bản ghi đã lưu trữ.

Ngôn ngữ và múi giờ luôn là của user.

## `odoo.user`

```js
{ id, name, lang, tz, companies: [{ id, name }], currentCompanyId }
```

`tz` là múi giờ của user trong Odoo. User chưa đặt múi giờ thì là `UTC`.

## Hàm ngày giờ

Các hàm này chạy ngay, không cần `await`, và tính theo `odoo.user.tz`, kể cả khi có giờ mùa hè. Ngày viết `"YYYY-MM-DD"`, ngày giờ viết `"YYYY-MM-DD HH:MM:SS"`.

| Hàm | Kết quả | Ví dụ |
|---|---|---|
| `odoo.today()` | Ngày hôm nay theo giờ địa phương | `"2026-12-04"` |
| `odoo.addDays(ngày, n)` | Cộng `n` ngày (số nguyên, âm được) | `odoo.addDays("2026-12-01", -7)` → `"2026-11-24"` |
| `odoo.dayRange(từ, đến = từ)` | `{ start, end }` theo UTC, bao trọn các ngày địa phương từ `từ` tới hết `đến`. `end` không tính | `odoo.dayRange("2026-12-01")` → `{ start: "2026-11-30 17:00:00", end: "2026-12-01 17:00:00" }` với giờ Việt Nam |
| `odoo.toLocal(utc)` | Đổi ngày giờ UTC của Odoo sang giờ địa phương. `false`/`null` giữ nguyên | `"2026-12-01 03:00:00"` → `"2026-12-01 10:00:00"` |
| `odoo.toUtc(local)` | Đổi giờ địa phương sang UTC để lọc | `"2026-12-01 00:00:00"` → `"2026-11-30 17:00:00"` |
| `odoo.tz` | Tên múi giờ | `"Asia/Ho_Chi_Minh"` |

Dùng `dayRange` cho trường ngày giờ (`datetime`):

```js
const r = odoo.dayRange('2026-12-01', '2026-12-31');
const domain = [['date_order', '>=', r.start], ['date_order', '<', r.end]];
```

Trường chỉ có ngày (`date`, ví dụ `invoice_date_due`) không có múi giờ, so sánh thẳng với `odoo.today()`.

Đầu vào sai, như `"2026-02-31"` hay `"10:70"`, làm hàm báo `TypeError` có tên hàm.

## `console.log`

In ra mảng `logs` của kết quả. Dùng để gỡ lỗi, không thay cho `return`.
