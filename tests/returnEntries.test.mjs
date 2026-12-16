import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReturnEntries } from "../src/utils/returnEntries.js";

const inv = {
  id: "i1",
  invoice_number: "INV-1",
  type: "sale",
  client_id: "c1",
  subtotal: 80,
  total_amount: 72,
  tax_rate: 0,
  created_at: "2026-01-01T10:00:00Z",
  items: [{ product_id: "p1", product_name: "كرتونة", quantity: 10, total_price: 100 }],
};
const base = { invoices: [inv], products: [{ id: "p1", name: "كرتونة" }] };
const note = "مرتجع فاتورة INV-1 — 2/1/2026 (كرتونة)";
const legacy = {
  reference_type: "return",
  product_id: "p1",
  quantity: 2,
  unit_cost: 10,
  notes: note,
  created_at: "2026-01-02",
};

test("مرتجع السحابة: القيمة المحفوظة والبنود من الحركات", () => {
  const [r, ...rest] = buildReturnEntries({
    ...base,
    invoice_returns: [{ id: "r1", invoice_id: "i1", total_amount: 18, created_at: "2026-01-02T09:00:00Z" }],
    stock_movements: [{ reference_type: "return", reference_id: "r1", product_id: "p1", quantity: 2 }],
  });
  assert.equal(rest.length, 0);
  assert.equal(r.value, 18);
  assert.equal(r.number, "RET-INV-1-1");
  assert.deepEqual([r.lines[0].quantity, r.lines[0].unit_price, r.estimated], [2, 10, false]);
});

test("مرتجع قديم: يتجمع في عنصر واحد بقيمة بعد خصم الفاتورة", () => {
  const out = buildReturnEntries({ ...base, stock_movements: [legacy, { ...legacy, quantity: 1 }] });
  assert.equal(out.length, 1);
  assert.equal(out[0].value, 27);
  assert.equal(out[0].estimated, true);
});

test("حركة أقدم من الفاتورة أو فاتورة غير موجودة لا تظهر", () => {
  const stock_movements = [
    { ...legacy, created_at: "2025-12-01" },
    { ...legacy, notes: "مرتجع فاتورة INV-9 — x (y)" },
  ];
  assert.equal(buildReturnEntries({ ...base, stock_movements }).length, 0);
});
