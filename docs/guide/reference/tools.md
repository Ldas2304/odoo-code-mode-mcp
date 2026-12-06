# Hai tool `search` và `execute`

Server có đúng 2 tool. Cả hai đều có chú thích `readOnlyHint: true` và `destructiveHint: false` theo chuẩn MCP.

## Đầu vào

Cả hai tool nhận một tham số:

| Tham số | Kiểu | Nội dung |
|---|---|---|
| `code` | string, không rỗng | Thân một hàm async (dùng `return`), hoặc một hàm mũi tên async như `async () => ...` |

## `search`

Chạy `code` với biến toàn cục `spec`. Tool này không gọi Odoo, chỉ đọc spec đã dựng sẵn.

```text
spec = {
  odoo: {
    version: "20.0",
    user: { id, name, lang, tz, companies: [{ id, name }], currentCompanyId },
    notes: [ ...ghi chú về ngày giờ, many2one, tiền tệ... ]
  },
  readMethods: ["search", "search_read", "search_count", "read", "read_group", "fields_get", "name_search"],
  models: [
    { model: "sale.order", name: "Sales Order",
      fields: { <tên trường>: { type, string, relation?, selection?, store, required?, help?, aggregator? } } }
  ]
}
```

| Thuộc tính trường | Ý nghĩa |
|---|---|
| `type` | Kiểu Odoo: `char`, `many2one`, `monetary`, `datetime`... |
| `string` | Nhãn hiển thị, theo ngôn ngữ của user |
| `relation` | Model đích của trường quan hệ |
| `selection` | Các cặp `[giá trị, nhãn]` của trường lựa chọn |
| `store` | `true` nếu lưu trong database. Chỉ trường lưu mới nhóm được trong `read_group` |
| `required` | Có mặt khi trường bắt buộc |
| `help` | Trợ giúp của trường, cắt ở 200 ký tự |
| `aggregator` | Hàm tổng mặc định trong `read_group`, ví dụ `sum` |

Spec chỉ có những model user được đọc (lấy bằng `ir.model.get_available_models`), và chỉ những trường user được xem. Model và trường trong danh sách ẩn bị bỏ ra. Trường quan hệ trỏ tới model bị ẩn cũng bị bỏ ra.

## `execute`

Chạy `code` trong sandbox QuickJS, với đối tượng `odoo` để đọc Odoo (xem [API `odoo.*`](api-odoo.md)). Script không có mạng, file, `process` hay `require`.

## Kết quả

Cả hai tool trả về một đối tượng JSON:

| Trường | Có khi | Nội dung |
|---|---|---|
| `ok` | luôn có | `true` nếu chạy xong, `false` nếu lỗi |
| `result` | `ok: true` | Giá trị `return` của script |
| `error` | `ok: false` | `{ name, message }`, xem [Các loại lỗi](loi.md) |
| `logs` | có `console.log` | Các dòng đã in |
| `queries` | chỉ `execute` | Mỗi lần gọi Odoo một mục (xem dưới) |
| `truncated` | có lần gọi bị cắt | `true`: có thể còn dòng chưa đọc |
| `notes` | khi cần | Gợi ý cho AI, ví dụ quên `return`, hay kết quả bị cắt |
| `writes` | script có đề xuất ghi | Chuyện gì đã xảy ra với các thay đổi (xem dưới) |

Khi `ok` là `false`, kết quả MCP được đánh dấu `isError`.

Mỗi mục trong `queries`:

| Trường | Nội dung |
|---|---|
| `model`, `method` | Model và method đã gọi, theo tên mà script dùng (ví dụ `read_group` cả khi Odoo 20 chạy `formatted_read_group`) |
| `domain` | Điều kiện lọc |
| `fields` | Trường đã xin. `(stored fields)` nếu script không ghi rõ và server tự điền |
| `groupby` | Trường nhóm của `read_group` |
| `limit` | Giới hạn dòng thực tế đã gửi |
| `rows` | Số dòng nhận về |
| `truncated` | `true` nếu số dòng bằng giới hạn |
| `ms` | Thời gian gọi |
| `error` | Lỗi của lần gọi này, nếu có |

## Kết quả ghi

Khi script gọi `odoo.write` hay `odoo.action`, kết quả có thêm `writes`:

| `writes.status` | Nghĩa |
|---|---|
| `done` | Người dùng đồng ý, mọi thay đổi đã chạy |
| `partial` | Người dùng đồng ý, nhưng một thay đổi bị Odoo báo lỗi. Các thay đổi trước đó đã chạy và giữ nguyên, các thay đổi sau không chạy |
| `declined` | Người dùng bấm từ chối, hoặc đồng ý mà để trống ô lý do. Không gì thay đổi |
| `cancelled` | Người dùng đóng hộp. Không gì thay đổi |
| `timeout` | Hộp mở quá thời gian chờ (mặc định 10 phút). Không gì thay đổi |
| `unsupported` | Client không hiện được hộp xác nhận (ví dụ Claude Desktop). Không gì thay đổi, các lệnh đọc trong script vẫn chạy |
| `not_run` | Script lỗi hoặc vượt giới hạn (ví dụ quá 20 thay đổi), nên không đề xuất gì |

`writes.message` giải thích bằng lời cho AI. `writes.changes` có từng thay đổi: `model`, `id`, `action`, `record` (tên bản ghi Odoo trả về), `status` (`done`, `error`, `not_run`), `error` nếu có, và `chatter` (`posted` hay `failed`, kèm `chatterError`). Mô tả tool dặn AI báo đúng kết quả, và không tự gửi lại khi người dùng đã từ chối.

Khi ghi đang bật, tool `execute` không còn khai `readOnlyHint`.

## Ví dụ

```js
// search
return spec.models.filter(m => /purchase/.test(m.model)).map(m => m.model);
```

```js
// execute
const r = odoo.dayRange(odoo.today().slice(0, 8) + '01', odoo.today());
return await odoo.readGroup('sale.order',
  [['state', '=', 'sale'], ['date_order', '>=', r.start], ['date_order', '<', r.end]],
  ['amount_total:sum'], ['partner_id']);
```
