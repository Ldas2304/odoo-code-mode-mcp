# Cho trợ lý duyệt đề nghị và chuyển stage

Mặc định trợ lý chỉ đọc. Bài này hướng dẫn quản trị cho phép thêm một số thao tác ghi, ví dụ duyệt hoặc từ chối đề nghị của module `multi_level_approval`, chuyển stage cơ hội CRM hay công việc dự án. Mỗi lần ghi, người dùng phải đồng ý trong một hộp xác nhận thì thay đổi mới chạy.

## Trước khi bắt đầu

- **Client phải hiện được hộp xác nhận** (MCP elicitation). Claude Code có hỗ trợ. Claude Desktop hiện **chưa** hỗ trợ: người dùng Desktop vẫn đọc được bình thường, còn mọi lệnh ghi bị từ chối kèm lời giải thích. Muốn kiểm một client khác, chạy `scripts/elicitation-probe.mjs` trong client đó.
- **Key phải ghi được.** Trên Odoo 20, key chỉ đọc (`ro_…`) tắt ghi. Bỏ `ODOO_MCP_REQUIRE_RO_KEY=1` nếu đang bật, vì hai thiết lập này mâu thuẫn và server sẽ không khởi động.
- Trợ lý ghi bằng quyền của chính người dùng. File allowlist chỉ **thu hẹp** những gì trợ lý được làm, không cấp thêm quyền Odoo nào.

## 1. Chép file mẫu

Chép `writes.example.json` trong repo ra một chỗ cố định, ví dụ `C:\odoo-mcp\writes.json`. File mẫu cho phép:

| Model | Được làm | Hộp xác nhận hiện |
|---|---|---|
| `mla.request` | Duyệt; Từ chối kèm lý do | loại, số tiền, người đề nghị, trạng thái |
| `crm.lead` | Đổi `stage_id`; Đánh dấu thắng; Đánh dấu thua kèm lý do thua có sẵn | khách, doanh thu dự kiến, người phụ trách, stage cũ → mới |
| `project.task` | Đổi `stage_id` | dự án, người được giao, stage cũ → mới |

Model nào database không có (chưa cài app) thì tự bỏ qua.

## 2. Sửa cho hợp công ty

Mỗi model có ba mục:

- `fields`: các trường `odoo.write` được đổi. Chỉ trường đơn giản và many2one.
- `methods`: các method `odoo.action` được gọi, mỗi method có `label` (chữ hiện trong hộp) và `params` (các tham số **duy nhất** được nhận):
  - `"kind": "reason"`: ô chữ sửa được trong hộp, AI điền sẵn. Ô trống thì không đồng ý được.
  - `"kind": "value"`: giá trị AI chọn, hiện trong hộp nhưng không sửa được. Thêm `"relation": "<model>"` để hộp hiện tên thay vì id.
- `display`: các trường hiện trong hộp để người dùng nhận ra bản ghi.

Phải khai rõ tham số vì có method ghi mọi thứ được truyền vào. `crm.lead.action_set_lost(**values)` là ví dụ: nếu không khóa, AI có thể truyền thêm `user_id` hay `expected_revenue`. File mẫu chỉ cho `lost_reason_id`.

Những method sau **không khai được**, server báo lỗi và không khởi động: method bắt đầu bằng `_`, `create`, `copy`, `unlink`, `write` (dùng `fields` thay thế), `update`, `load`, `name_create`, `web_save`, `web_save_multi`, `sudo`, `with_user`, `with_company`, `with_context`, `with_env`.

Không muốn ghi chú vào chatter thì thêm `"chatterNote": false`. Muốn đổi câu ghi chú thì đặt `"chatterNote": "câu của công ty"`.

## 3. Bật trong cấu hình

Thêm biến vào mục `env` của server (Claude Code: `claude mcp add ... -e ODOO_MCP_WRITES=...`):

```json
"ODOO_MCP_WRITES": "C:\\odoo-mcp\\writes.json"
```

Khởi động lại client. Hỏi trợ lý "spec.writes có gì" (hay nhờ nó gọi `search` với `return spec.writes`) để chắc server đã nhận file: `enabled: true` và danh sách model đúng như file.

## 4. Thử một lần

1. Trong Claude Code, nhờ: "Chuyển cơ hội Lắp đặt kho sang Đàm phán".
2. Hộp xác nhận hiện ra, ghi tên cơ hội, khách, và "Stage: Đề xuất → Đàm phán". Các tên này server tự đọc từ Odoo, không lấy từ chữ AI viết.
3. Bấm đồng ý, rồi mở kanban CRM: cơ hội đã sang Đàm phán, và chatter có dòng "thực hiện qua trợ lý AI".
4. Thử lại và bấm từ chối: không gì thay đổi, AI báo người dùng không đồng ý và không tự gửi lại.

## Điều cần biết

- Một lần chạy đề xuất tối đa **20** thay đổi (mỗi bản ghi là một thay đổi). Nhiều hơn thì cả lần chạy bị dừng và AI được dặn chia nhỏ. Đổi bằng `ODOO_MCP_MAX_CHANGES`.
- Hộp chờ tối đa **10 phút** (`ODOO_MCP_CONFIRM_TIMEOUT_MIN`). Quá giờ thì không gì chạy.
- Các thay đổi chạy lần lượt. Odoo báo lỗi ở thay đổi nào (ví dụ "không phải lượt duyệt của bạn") thì dừng ở đó: các thay đổi trước giữ nguyên, các thay đổi sau không chạy.
- Ghi chú chatter cần user có địa chỉ email (Odoo đòi email người gửi). Thiếu email thì thay đổi vẫn chạy, kết quả báo ghi chú không đăng được.
- Nhật ký trên máy ghi lựa chọn và kết quả từng thay đổi, không ghi giá trị hay lý do. Xem [Biến môi trường và giới hạn](../reference/cau-hinh.md#bảo-mật-và-nhật-ký).
