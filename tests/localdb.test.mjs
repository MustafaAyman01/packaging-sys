import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { createDatabase } from "../src/db/database.js";
import { createRepository } from "../src/db/repository.js";
import { AUTH_STORES, STORES } from "../src/db/schema.js";

const SNAPSHOT = {
  products: [
    { id: "p1", sku: "A1", name: "قميص" },
    { id: "p2", sku: "A2", name: "بنطلون" },
  ],
  invoices: [{ id: "v1", invoice_number: "INV-1", items: [{ id: "it1", product_id: "p1", quantity: 1 }] }],
};

let n = 0;
async function setup() {
  const db = createDatabase(`test_${++n}`);
  await db.open();
  return { db, store: createRepository(db) };
}

const invoice = {
  id: "i1",
  invoice_number: "INV-1",
  type: "sale",
  items: [
    { id: "b", product_id: "p2", quantity: 1 },
    { id: "a", product_id: "p1", quantity: 2 },
  ],
};

test("creates every store", async () => {
  const { db } = await setup();
  assert.deepEqual(db.tables.map((t) => t.name).sort(), Object.keys({ ...STORES, ...AUTH_STORES }).sort());
});

test("saves invoice with ordered items", async () => {
  const { store } = await setup();
  await store.saveInvoice(invoice);
  assert.deepEqual(await store.getInvoice("i1"), invoice);
  await store.deleteInvoice("i1");
  assert.equal((await store.list("invoice_items")).length, 0);
});

test("rolls back a failed transaction", async () => {
  const { store } = await setup();
  await store.saveInvoice(invoice);
  await assert.rejects(store.saveInvoice({ ...invoice, id: "i2", items: [] }));
  await assert.rejects(
    store.atomic(["stock_levels"], async () => {
      await store.put("stock_levels", { id: "s1", product_id: "p1", quantity: 5 });
      throw new Error("abort");
    })
  );
  assert.equal((await store.list("stock_levels")).length, 0);
  assert.equal((await store.list("invoices")).length, 1);
});

test("allows one open cash session", async () => {
  const { store } = await setup();
  await store.put("cash_sessions", { id: "c1", status: "open" });
  await assert.rejects(store.put("cash_sessions", { id: "c2", status: "open" }));
  await store.put("cash_sessions", { id: "c1", status: "closed" });
  await store.put("cash_sessions", { id: "c2", status: "open" });
});

test("allows several products without sku", async () => {
  const { store } = await setup();
  await store.put("products", { id: "x", name: "A", sku: "" });
  await store.put("products", { id: "y", name: "B", sku: "" });
  assert.equal((await store.search("products", "name", "a")).length, 1);
});

test("round-trips a snapshot and keeps old data when import fails", async () => {
  const { store } = await setup();
  await store.importSnapshot(SNAPSHOT);
  const out = await store.exportSnapshot();
  assert.equal(out.products.length, SNAPSHOT.products.length);
  assert.equal(out.invoices.length, SNAPSHOT.invoices.length);
  const dup = { id: "d", sku: "DUP" };
  await assert.rejects(store.importSnapshot({ products: [dup, { ...dup, id: "e" }] }));
  assert.equal((await store.list("products")).length, SNAPSHOT.products.length);
});
