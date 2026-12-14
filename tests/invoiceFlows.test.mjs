import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveInitialPayment,
  toRpcItems,
  isWalkInCreditSale,
  isMissingRpc,
  walkInOutstanding,
} from "../src/utils/invoiceFlows.js";

test("initial payment follows form status", () => {
  assert.equal(resolveInitialPayment({ status: "paid" }, 500), 500);
  assert.equal(resolveInitialPayment({ status: "partial", paid_amount: "200" }, 500), 200);
  assert.equal(resolveInitialPayment({ status: "partial", paid_amount: "900" }, 500), 500);
  assert.equal(resolveInitialPayment({ status: "partial", paid_amount: "-5" }, 500), 0);
  assert.equal(resolveInitialPayment({ status: "confirmed", paid_amount: 300 }, 500), 0);
});

test("rpc items drop display fields and empty rows", () => {
  const out = toRpcItems([
    { id: "a", product_id: "p", quantity: "2", unit_price: "10", discount_percent: "", product_name: "x", total_price: 20 },
    { id: "b", product_id: "", quantity: 1 },
  ]);
  assert.deepEqual(out, [{ id: "a", product_id: "p", quantity: 2, unit_price: 10, discount_percent: 0 }]);
});

test("walk-in credit sale detection", () => {
  const walk = { name: "عميل نقدي (بيع سريع)" };
  assert.equal(isWalkInCreditSale({ type: "sale", client: walk, total: 100, paid: 50 }), true);
  assert.equal(isWalkInCreditSale({ type: "sale", client: walk, total: 100, paid: 100 }), false);
  assert.equal(isWalkInCreditSale({ type: "sale", client: { name: "أحمد" }, total: 100, paid: 0 }), false);
  assert.equal(isWalkInCreditSale({ type: "purchase", client: walk, total: 100, paid: 0 }), false);
});

test("missing rpc detection", () => {
  assert.equal(isMissingRpc({ code: "PGRST202" }), true);
  assert.equal(isMissingRpc({ message: "Could not find the function public.x" }), true);
  assert.equal(isMissingRpc({ code: "42501", message: "denied" }), false);
  assert.equal(isMissingRpc(null), false);
});

test("walk-in outstanding ignores cancelled/paid and normal clients", () => {
  const data = {
    clients: [{ id: "w", name: "عميل نقدي" }, { id: "c", name: "أحمد" }],
    invoices: [
      { id: "1", type: "sale", client_id: "w", total_amount: 100, paid_amount: 40, status: "partial" },
      { id: "2", type: "sale", client_id: "w", total_amount: 100, paid_amount: 100, status: "paid" },
      { id: "3", type: "sale", client_id: "w", total_amount: 100, paid_amount: 0, status: "cancelled" },
      { id: "4", type: "sale", client_id: "c", total_amount: 100, paid_amount: 0, status: "draft" },
    ],
  };
  const r = walkInOutstanding(data);
  assert.equal(r.count, 1);
  assert.equal(r.total, 60);
});
