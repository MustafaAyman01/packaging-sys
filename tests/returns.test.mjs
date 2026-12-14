import test from "node:test";
import assert from "node:assert/strict";
import { remainingQtys, computeReturn, hasReturns } from "../src/utils/returns.js";
import { findOrderExpenses } from "../src/utils/manufacturing.js";

const inv = {
  invoice_number: "INV-1", created_at: "2026-12-01T10:00:00Z",
  subtotal: 1000, discount_amount: 100, tax_rate: 14, total_amount: 1026,
  items: [{ id: "a", product_id: "p", quantity: 10, total_price: 1000, returned_quantity: 2 }],
};

test("return prorates discount and tax", () => {
  const r = computeReturn(inv, { a: 5 });
  assert.equal(r.discount_amount, 50);
  assert.equal(r.total_amount.toFixed(2), "513.00");
  assert.equal(computeReturn(inv, { a: 10 }).total_amount, 0);
});

test("remaining counts both server and legacy returns", () => {
  const moves = [{ product_id: "p", quantity: 3, reference_type: "return", notes: "مرتجع فاتورة INV-1 — x (p)", created_at: "2026-12-02" }];
  assert.equal(remainingQtys(inv, moves).a, 5);
  assert.equal(hasReturns(inv, []), true);
});

test("only the order's own expenses are matched", () => {
  const order = { id: "o", order_number: "M-1", order_date: "2026-12-01", expense_items: [{ title: "شحن", amount: 20 }] };
  const e = (id, title, amount) => ({ id, title, amount, category: "تصنيع", expense_date: "2026-12-01" });
  const list = [e("1", "شحن — أمر تصنيع M-1", 20), e("2", "شحن — أمر تصنيع M-10", 20)];
  assert.deepEqual([...findOrderExpenses(order, list, [order])], ["1"]);
  assert.equal(findOrderExpenses(order, list, [order, { id: "x", order_number: "M-1" }]).size, 0);
});
