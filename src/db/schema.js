export const DB_NAME = "unifra_offline";

export const AUTH_STORES = { credentials: "user_id" };

export const STORES = {
  categories: "id, name",
  units: "id, name",
  products: "id, &sku, name, category_id, unit_id",
  clients: "id, name, phone",
  suppliers: "id, name, phone",
  stock_levels: "id, &product_id",
  stock_movements:
    "id, product_id, movement_type, created_at, [product_id+created_at], [reference_type+reference_id]",
  invoices:
    "id, &invoice_number, type, status, invoice_date, client_id, supplier_id, [type+status], [type+invoice_date], [client_id+invoice_date], [supplier_id+invoice_date]",
  invoice_items: "id, invoice_id, product_id",
  invoice_returns: "id, invoice_id, created_at",
  payments: "id, &idempotency_key, invoice_id, payment_date, method, [party_type+party_id]",
  cash_vouchers: "id, type, method, voucher_date",
  cash_sessions: "id, &open_key, status, opened_at",
  held_sales: "id, held_by, created_at",
  manufacturing_orders:
    "id, order_number, order_date, material_product_id, output_product_id, contractor_supplier_id",
  expenses: "id, category, method, expense_date, manufacturing_order_id",
  employees: "id, name",
  salary_payments: "id, employee_id, period_month, payment_date, [employee_id+period_month]",
  attendance: "id, employee_id, date, &[employee_id+date]",
  advances: "id, employee_id, advance_date",
  penalties: "id, employee_id, penalty_date",
  activity_log: "id, user_id, table_name, record_id, created_at, [table_name+created_at]",
  profiles: "id, &email, role",
  organizations: "id",
  feature_flags: "id, &feature_key",
  settings: "key",
};
