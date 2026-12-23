import { cancelReturn, createInvoice, recordReturn, setInvoiceStatus, updateInvoice } from "./invoices.js";
import { addOrderExpense, createOrder, deleteOrder } from "./manufacturing.js";
import {
  closeSession,
  deletePayment,
  openSession,
  recordPayment,
  sessionSummary,
  updatePayment,
} from "./money.js";
import { fail, newId, now } from "./shared.js";
import { getPageAccess, PAGE_ROLES } from "../../utils/permissions.js";

const PROCEDURES = {
  invoice_flows_ready: () => true,
  returns_mfg_ready: () => true,
  create_invoice_with_effects: createInvoice,
  update_invoice_with_effects: updateInvoice,
  set_invoice_status_with_effects: setInvoiceStatus,
  record_invoice_return: recordReturn,
  cancel_invoice_return: cancelReturn,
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

const SELLING = ["pos", "invoices"];

const PROCEDURE_PAGES = {
  create_invoice_with_effects: SELLING,
  update_invoice_with_effects: SELLING,
  set_invoice_status_with_effects: SELLING,
  record_invoice_return: SELLING,
  cancel_invoice_return: SELLING,
  record_payment: ["payments", "invoices", "pos", "clients", "suppliers"],
  update_payment_with_effects: ["payments"],
  delete_payment_with_effects: ["payments"],
  open_cash_session: ["cash_register", "pos"],
  close_cash_session: ["cash_register"],
  get_cash_session_summary: ["cash_register", "pos"],
  create_manufacturing_order: ["manufacturing_orders"],
  add_manufacturing_expense: ["manufacturing_orders"],
  delete_manufacturing_order: ["manufacturing_orders"],
};

const PROTECTED_TABLES = ["profiles", "organizations", "feature_flags", "credentials", "settings"];

async function authorize(auth, name) {
  const pages = PROCEDURE_PAGES[name];
  if (!auth || !pages) return;
  const me = await auth.actor();
  const allowed = pages.some((id) => getPageAccess(me, { id, roles: PAGE_ROLES[id] }, me.role) === "edit");
  const restricted =
    ["delete_payment_with_effects", "cancel_invoice_return"].includes(name) &&
    !["owner", "admin"].includes(me.role);
  if (!allowed || restricted) fail("ليس لديك صلاحية لتنفيذ هذه العملية");
}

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
  let single = false;
  const where = (test) => (filters.push(test), builder);

  const run = () =>
    db.transaction("rw", db.tables, async () => {
      if (table === "credentials" || (action !== "select" && PROTECTED_TABLES.includes(table))) {
        fail("العملية غير مسموحة");
      }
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
      if (max) rows = rows.slice(0, max);
      if (table === "activity_log") {
        const names = new Map((await db.profiles.toArray()).map((p) => [p.id, p.full_name]));
        rows = rows.map((r) => ({ ...r, profiles: { full_name: names.get(r.user_id) } }));
      }
      return single ? (rows[0] ?? null) : rows;
    });

  const builder = {
    select: () => builder,
    single: () => ((single = true), builder),
    maybeSingle: () => ((single = true), builder),
    insert: (rows) => ((action = "insert"), (payload = rows), builder),
    delete: () => ((action = "delete"), builder),
    eq: (key, value) => where((r) => r[key] === value),
    gte: (key, value) => where((r) => r[key] >= value),
    in: (key, values) => where((r) => values.includes(r[key])),
    not: (key) => where((r) => r[key] != null),
    like: (key, pattern) => where((r) => String(r[key] || "").startsWith(pattern.replaceAll("%", ""))),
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

export function createLocalBackend(db, { auth } = {}) {
  const run = (name, args) => {
    const account = auth?.procedures[name];
    if (account) return settle((async () => account(args))());
    const procedure = PROCEDURES[name];
    if (!procedure) {
      return Promise.resolve({ data: null, error: new Error(`العملية غير متاحة أوفلاين: ${name}`) });
    }
    return settle(
      db.transaction("rw", db.tables, async () => {
        await authorize(auth, name);
        return procedure(db, args);
      })
    );
  };

  return {
    auth,
    rpc: (name, args = {}) => run(name, args),
    from: (table) => query(db, table),
  };
}
