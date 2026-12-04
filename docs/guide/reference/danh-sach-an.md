# Danh sách ẩn mặc định

Server luôn ẩn các model và trường dưới đây, kể cả với admin Odoo. Danh sách gồm tên của cả Odoo 18 lẫn Odoo 20. Tên nào database không có thì đơn giản là không xuất hiện. File `ODOO_MCP_HIDDEN` được **gộp** thêm vào danh sách này (xem [Ẩn thêm dữ liệu nhạy cảm](../how-to/an-them-du-lieu.md)).

Nguồn: `DEFAULT_HIDDEN` trong `src/config.ts`.

## Model

| Model | Nội dung | Phiên bản |
|---|---|---|
| `res.partner.bank` | Tài khoản ngân hàng | 18, 20 |
| `res.users.apikeys` | API key | 18, 20 |
| `hr.contract` | Hợp đồng, lương | 18 (khi cài app Hợp đồng nhân viên) |
| `hr.version` | Hồ sơ nhân viên theo thời gian: hợp đồng, lương, giấy tờ | 20 |
| `hr.employee.departure` | Thông tin nghỉ việc | 20 |
| `hr.payslip`, `hr.payslip.line` | Phiếu lương | Enterprise |

Trường quan hệ trỏ tới một model bị ẩn cũng bị bỏ khỏi spec, ví dụ `res.partner.bank_ids` hay `hr.employee.version_ids`.

## Trường

`res.partner`: `bank_ids`.

`hr.employee`, và cả `res.users` (vì app Nhân viên chép các trường riêng của nhân viên sang user):

| Nhóm | Trường |
|---|---|
| Giấy tờ | `identification_id`, `ssnid`, `passport_id`, `passport_expiration_date`, `permit_no`, `visa_no`, `visa_expire`, `work_permit_expiration_date`, `id_card`, `driving_license`, `has_work_permit` |
| Địa chỉ và liên hệ riêng | `private_street`, `private_street2`, `private_city`, `private_zip`, `private_state_id`, `private_country_id`, `private_phone`, `private_phone_sanitized`, `private_phone_formatted`, `private_email`, `distance_home_work`, `km_home_work` |
| Cá nhân và gia đình | `birthday`, `age`, `place_of_birth`, `country_of_birth`, `sex`, `marital`, `children`, `spouse_complete_name`, `spouse_birthdate` |
| Liên hệ khẩn cấp | `emergency_contact`, `emergency_phone`, `emergency_phone_sanitized`, `emergency_phone_formatted` |
| Ngân hàng | `bank_account_id`, `bank_account_ids`, `primary_bank_account_id`, `employee_bank_account_ids`, `salary_distribution` |
| Hợp đồng và lương | `contract_id`, `contract_ids`, `wage`, `hourly_cost`, `contract_date_start`, `contract_date_end`, `first_contract_date`, `trial_date_end`, `fixed_term`, `structure_type_id`, `contract_template_id` |
| Nghỉ việc | `departure_id`, `departure_reason_id`, `departure_description`, `dismissal_date`, `departure_date` |
| Khác | `additional_note`, `pin` (mã PIN chấm công) |

Các thông tin công việc như `name`, `job_id`, `department_id`, `parent_id`, `work_email` vẫn đọc được, trong phạm vi quyền Odoo của user.

## Khi một mục bị ẩn

- Không có trong spec, nên AI không biết nó tồn tại.
- Mọi cách đọc đều bị chặn với lỗi `HiddenError` trước khi gửi tới Odoo: trong danh sách trường, trong domain (kể cả đi qua quan hệ), trong `read_group` (tổng hay nhóm), trong thứ tự sắp xếp.
- Script không ghi rõ trường cần đọc thì server tự điền danh sách trường, đã trừ trường ẩn.

## File mẫu cho giá vốn

[`hidden.example.json`](../../../hidden.example.json) ẩn thêm giá vốn, giá trị tồn kho và biên lợi nhuận:

| Model | Trường |
|---|---|
| `stock.valuation.layer` (cả model, chỉ có ở 18) | |
| `product.template` | `standard_price` |
| `product.product` | `standard_price`, `avg_cost`, `total_value`, `value_svl` |
| `stock.quant` | `value` |
| `stock.move` | `price_unit`, `value`, `value_manual`, `remaining_value`, `value_justification`, `value_computed_justification` |
| `sale.order` | `margin`, `margin_percent` |
| `sale.order.line` | `purchase_price`, `margin`, `margin_percent` |
