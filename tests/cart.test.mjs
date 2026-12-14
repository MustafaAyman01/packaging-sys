import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addCartLine,
  withLineIds,
  quantitiesByProduct,
  countProducts,
} from "../src/utils/cart.js";

let n = 0;
const id = () => `l${++n}`;
const p = { id: "p1", sku: "A", name: "منتج", sale_price: 10 };

test("كل مسح يضيف سطر مستقل والإجمالي ثابت", () => {
  const cart = addCartLine(addCartLine([], p, id), p, id);
  assert.equal(cart.length, 2);
  assert.notEqual(cart[0].line_id, cart[1].line_id);
  assert.equal(cart.reduce((s, l) => s + l.quantity * l.unit_price, 0), 20);
  assert.deepEqual(quantitiesByProduct(cart), [{ product_id: "p1", name: "منتج", need: 2 }]);
  assert.equal(countProducts(cart), 1);
});

test("تكرار الإضافة ما بيزودش كمية أي سطر", () => {
  const cart = [p, p, p].reduce((c, x) => addCartLine(c, x, id), []);
  assert.deepEqual(cart.map((l) => l.quantity), [1, 1, 1]);
});

test("المسودات القديمة تاخد line_id", () => {
  const [a, b] = withLineIds([{ product_id: "p1" }, { product_id: "p2", line_id: "x" }], id);
  assert.ok(a.line_id);
  assert.equal(b.line_id, "x");
});
