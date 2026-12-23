import "fake-indexeddb/auto";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createDatabase } from "../src/db/database.js";
import { createLocalBackend } from "../src/db/local/backend.js";
import { adjustStock, applyChanges, initLocalData } from "../src/db/local/data.js";
import { createRepository } from "../src/db/repository.js";

const server = await createServer({
  configFile: false,
  logLevel: "silent",
  server: { middlewareMode: true, hmr: false, ws: false },
});
const { buildStatementEntries } = await server.ssrLoadModule("/src/features/print/statement.js");
after(() => server.close());

let n = 0;
async function setup() {
  const db = createDatabase(`ops_${++n}`);
  await db.open();
  await db.products.bulkAdd([
    { id: "raw", name: "خامة", cost_price: 10 },
    { id: "out", name: "منتج", cost_price: 0 },
  ]);
  await db.stock_levels.bulkAdd([{ id: "s1", product_id: "raw", quantity: 100 }]);
  await db.clients.bulkAdd([
    { id: "c1", name: "عميل" },
    { id: "cash", name: "عميل نقدي" },
  ]);
  await db.suppliers.add({ id: "sup", name: "مقاول" });
  const sb = createLocalBackend(db);
  const call = async (name, args) => {
    const { data, error } = await sb.rpc(name, args);
    if (error) throw error;
    return data;
  };
  const stock = async (id) => (await db.stock_levels.where("product_id").equals(id).first())?.quantity || 0;
  return { db, sb, call, stock };
}

const sale = (extra = {}) => ({
  p_invoice_id: "i1",
  p_type: "sale",
  p_client_id: "c1",
  p_discount_amount: 20,
  p_tax_rate: 14,
  p_items: [
    { product_id: "raw", quantity: 5, unit_price: 20 },
    { product_id: "raw", quantity: 5, unit_price: 20 },
  ],
  p_payment: null,
  ...extra,
});

test("creates, edits and cancels an invoice with stock", async () => {
  const { db, call, stock } = await setup();
  const { invoice } = await call("create_invoice_with_effects", sale());
  assert.equal(invoice.total_amount, 205.2);
  assert.equal(invoice.items.length, 2);
  assert.equal(await stock("raw"), 90);
  assert.equal((await call("create_invoice_with_effects", sale())).status, "already_applied");
  await call("update_invoice_with_effects", {
    ...sale(),
    p_discount_amount: 0,
    p_items: [{ ...invoice.items[0], quantity: 4 }],
  });
  assert.equal(await stock("raw"), 96);
  await call("set_invoice_status_with_effects", { p_invoice_id: "i1", p_status: "cancelled" });
  assert.equal(await stock("raw"), 100);
  assert.ok((await db.stock_movements.count()) >= 4);
});

test("rolls back every table when a sale fails", async () => {
  const { db, call, stock } = await setup();
  await assert.rejects(
    call("create_invoice_with_effects", sale({ p_payment: { amount: 10, method: "bitcoin" } }))
  );
  assert.equal(await db.invoices.count(), 0);
  assert.equal(await db.stock_movements.count(), 0);
  assert.equal(await stock("raw"), 100);
  await assert.rejects(call("create_invoice_with_effects", sale({ p_client_id: "cash" })));
});

test("returns prorate the discount, block repeats and keep the statement balanced", async () => {
  const { db, call, stock } = await setup();
  const { invoice } = await call(
    "create_invoice_with_effects",
    sale({ p_payment: { amount: 205.2, method: "cash" } })
  );
  const ret = {
    p_return_id: "r1",
    p_invoice_id: "i1",
    p_lines: [{ invoice_item_id: invoice.items[0].id, quantity: 5 }],
  };
  const result = await call("record_invoice_return", ret);
  assert.equal(result.new_total_amount, 102.6);
  assert.equal(result.credit_issued, 102.6);
  assert.equal(await stock("raw"), 95);
  assert.equal((await call("record_invoice_return", ret)).status, "already_applied");
  await assert.rejects(call("record_invoice_return", { ...ret, p_return_id: "r2" }));
  const data = await createRepository(db).exportSnapshot();
  data.invoice_returns = await db.invoice_returns.toArray();
  const entries = buildStatementEntries({ id: "c1" }, "client", data);
  assert.equal(entries.at(-1).balance, -102.6);
});

test("purchase returns reduce stock and supplier debt", async () => {
  const { call, stock } = await setup();
  const { invoice } = await call("create_invoice_with_effects", {
    p_invoice_id: "p1",
    p_type: "purchase",
    p_supplier_id: "sup",
    p_tax_rate: 10,
    p_items: [{ product_id: "raw", quantity: 10, unit_price: 8 }],
  });
  const result = await call("record_invoice_return", {
    p_return_id: "pr",
    p_invoice_id: "p1",
    p_lines: [{ invoice_item_id: invoice.items[0].id, quantity: 5 }],
  });
  assert.equal(result.new_total_amount, 44);
  assert.equal(await stock("raw"), 105);
});

test("separates drawer cash from transfers and locks closed sessions", async () => {
  const { db, sb, call } = await setup();
  const session = await call("open_cash_session", { p_opening_balance: 100 });
  await assert.rejects(call("open_cash_session", { p_opening_balance: 0 }));
  await call("create_invoice_with_effects", sale());
  const methods = ["cash", "instapay", "vodafone_cash", "bank_transfer", "card", "check"];
  for (const method of methods) {
    await call("record_payment", {
      p_idempotency_key: method,
      p_amount: 10,
      p_method: method,
      p_allocations: [{ invoice_id: "i1", amount: 10 }],
    });
  }
  const summary = await call("get_cash_session_summary", { p_session_id: session.id });
  assert.equal(summary.expected_balance, 110);
  assert.equal(Object.keys(summary.non_cash_net).length, 5);
  const [payment] = await db.payments.where("idempotency_key").equals("cash").toArray();
  assert.equal(payment.cash_session_id, session.id);
  await call("update_payment_with_effects", { p_payment_id: payment.id, p_amount: 15, p_method: "cash" });
  assert.equal((await db.invoices.get("i1")).paid_amount, 65);
  await call("close_cash_session", { p_session_id: session.id, p_actual_closing_balance: 115 });
  await assert.rejects(call("delete_payment_with_effects", { p_payment_id: payment.id }));
  await assert.rejects(
    call("update_payment_with_effects", { p_payment_id: payment.id, p_amount: 1, p_method: "cash" })
  );
  const { data: closed } = await sb.from("cash_sessions").select("id").eq("status", "closed");
  assert.equal(closed.length, 1);
});

test("manufacturing with a contractor is atomic and reversible", async () => {
  const { db, call, stock } = await setup();
  const order = {
    id: "m1",
    material_product_id: "raw",
    material_quantity_used: 10,
    output_product_id: "out",
    output_quantity: 5,
    contractor_supplier_id: "sup",
    expense_items: [
      { id: "e1", title: "تشغيل", amount: 50, toContractor: true },
      { id: "e2", title: "نقل", amount: 25 },
    ],
  };
  await assert.rejects(
    call("create_manufacturing_order", { p_order: { ...order, material_quantity_used: 999 } })
  );
  const { order: saved } = await call("create_manufacturing_order", { p_order: order });
  assert.equal(saved.cost_per_unit, 35);
  assert.equal(await stock("out"), 5);
  assert.equal(await db.invoices.count(), 1);
  assert.equal(await db.expenses.count(), 1);
  await call("delete_manufacturing_order", { p_order_id: "m1" });
  assert.equal(await stock("raw"), 100);
  assert.equal(await stock("out"), 0);
  assert.equal(await db.invoices.count(), 0);
  assert.equal(await db.expenses.count(), 0);
});

test("generic writes are logged and respect the session lock", async () => {
  const { db, call } = await setup();
  const session = await call("open_cash_session", { p_opening_balance: 0 });
  const expense = { id: "x", title: "إيجار", amount: 5, method: "cash", created_at: "2026-01-01" };
  await applyChanges(db, "expenses", [], [expense]);
  const stored = await db.expenses.get("x");
  assert.equal(stored.cash_session_id, session.id);
  await call("close_cash_session", { p_session_id: session.id, p_actual_closing_balance: 0 });
  await assert.rejects(applyChanges(db, "expenses", [stored], []));
  await assert.rejects(applyChanges(db, "expenses", [stored], [{ ...stored, amount: 1 }]));
  assert.equal(await db.expenses.count(), 1);
  assert.ok((await db.activity_log.where("table_name").equals("expenses").count()) === 1);
  await adjustStock(db, "raw", -1000);
  assert.equal((await db.stock_levels.get("s1")).quantity, 0);
});

test("migrates saved data once", async () => {
  const db = createDatabase(`ops_${++n}`);
  await db.open();
  const legacy = () => ({
    invoices: [
      { id: "a", invoice_number: "X" },
      { id: "b", invoice_number: "X" },
    ],
  });
  const first = await initLocalData(db, legacy);
  assert.equal(first.invoices.length, 2);
  const second = await initLocalData(db, () => ({}));
  assert.equal(second.invoices.length, 2);
});

test("cancelling a return restores invoice, stock and allows a new return", async () => {
  const { db, call, stock } = await setup();
  const { invoice } = await call(
    "create_invoice_with_effects",
    sale({ p_payment: { amount: 205.2, method: "cash" } })
  );
  await call("record_invoice_return", {
    p_return_id: "r1",
    p_invoice_id: "i1",
    p_lines: [{ invoice_item_id: invoice.items[0].id, quantity: 5 }],
  });
  const result = await call("cancel_invoice_return", { p_return_id: "r1" });
  assert.equal(result.new_total_amount, 205.2);
  assert.equal(result.credit_outstanding, 102.6);
  assert.equal(await stock("raw"), 90);
  assert.equal(await db.invoice_returns.count(), 0);
  assert.equal((await call("cancel_invoice_return", { p_return_id: "r1" })).status, "already_cancelled");
  const again = await call("record_invoice_return", {
    p_return_id: "r3",
    p_invoice_id: "i1",
    p_lines: [{ invoice_item_id: invoice.items[0].id, quantity: 5 }],
  });
  assert.equal(again.new_total_amount, 102.6);
});

test("editing a walk-in invoice collects the increase", async () => {
  const { db, call } = await setup();
  await db.cash_sessions.add({ id: "s", status: "open", opening_balance: 0 });
  await call(
    "create_invoice_with_effects",
    sale({
      p_client_id: "cash",
      p_discount_amount: 0,
      p_tax_rate: 0,
      p_payment: { amount: 200, method: "cash" },
    })
  );
  const edit = (extra) => ({
    p_invoice_id: "i1",
    p_client_id: "cash",
    p_discount_amount: 0,
    p_tax_rate: 0,
    p_items: [{ product_id: "raw", quantity: 15, unit_price: 20 }],
    ...extra,
  });
  await assert.rejects(call("update_invoice_with_effects", edit()));
  const result = await call(
    "update_invoice_with_effects",
    edit({ p_collect_amount: 100, p_collect_method: "cash" })
  );
  assert.equal(result.invoice.paid_amount, 300);
  assert.equal(result.invoice.status, "paid");
  assert.equal((await db.payments.where("invoice_id").equals("i1").toArray()).length, 2);
});
