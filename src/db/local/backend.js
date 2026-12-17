import { createInvoice, recordReturn, setInvoiceStatus, updateInvoice } from "./invoices.js";
import { addOrderExpense, createOrder, deleteOrder } from "./manufacturing.js";
import {
  closeSession,
  deletePayment,
  openSession,
  recordPayment,
  sessionSummary,
  updatePayment,
} from "./money.js";
import { newId, now } from "./shared.js";

const PROCEDURES = {
  invoice_flows_ready: () => true,
  returns_mfg_ready: () => true,
  create_invoice_with_effects: createInvoice,
  update_invoice_with_effects: updateInvoice,
  set_invoice_status_with_effects: setInvoiceStatus,
  record_invoice_return: recordReturn,
  record_payment: recordPayment,
  update_payment_with_effects: updatePayment,
  delete_payment_with_effects: deletePayment,
  open_cash_session: openSession,
  close_cash_session: closeSession,
  get_cash_session_summary: sessionSummary,
  create_manufacturing_order: createOrder,
  add_manufacturing_expense: addOrderExpense,
  delete_manufacturing_order: deleteOrder,
};

const settle = (work) =>
  work.then(
    (data) => ({ data, error: null }),
    (error) => ({ data: null, error })
  );

function query(db, table) {
  const filters = [];
  let sort = null;
  let max = null;
  let action = "select";
  let payload = null;
  const where = (test) => (filters.push(test), builder);

  const run = () =>
    db.transaction("rw", db.tables, async () => {
      if (action === "insert") {
        const rows = [payload].flat().map((row) => ({ id: newId(), created_at: now(), ...row }));
        await db.table(table).bulkAdd(rows);
        return rows;
      }
      let rows = (await db.table(table).toArray()).filter((row) => filters.every((f) => f(row)));
      if (action === "delete") {
        await db.table(table).bulkDelete(rows.map((r) => r.id));
        return rows;
      }
      if (sort) {
        const [key, direction] = sort;
        rows.sort((a, b) => direction * String(a[key] ?? "").localeCompare(String(b[key] ?? "")));
      }
      return max ? rows.slice(0, max) : rows;
    });

  const builder = {
    select: () => builder,
    insert: (rows) => ((action = "insert"), (payload = rows), builder),
    delete: () => ((action = "delete"), builder),
    eq: (key, value) => where((r) => r[key] === value),
    gte: (key, value) => where((r) => r[key] >= value),
    in: (key, values) => where((r) => values.includes(r[key])),
    not: (key) => where((r) => r[key] != null),
    ilike: (key, pattern) => {
      const needle = pattern.replaceAll("%", "").toLowerCase();
      return where((r) =>
        String(r[key] || "")
          .toLowerCase()
          .startsWith(needle)
      );
    },
    order: (key, options = {}) => ((sort = [key, options.ascending === false ? -1 : 1]), builder),
    limit: (count) => ((max = count), builder),
    then: (resolve, reject) => settle(run()).then(resolve, reject),
  };
  return builder;
}

export function createLocalBackend(db) {
  return {
    rpc: (name, args = {}) => {
      const procedure = PROCEDURES[name];
      if (!procedure) {
        return Promise.resolve({ data: null, error: new Error(`العملية غير متاحة أوفلاين: ${name}`) });
      }
      return settle(db.transaction("rw", db.tables, async () => procedure(db, args)));
    },
    from: (table) => query(db, table),
  };
}
