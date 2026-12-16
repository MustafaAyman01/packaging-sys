import { generateId } from "./format.js";

export const addCartLine = (cart, product, makeId = generateId) => [
  ...cart,
  {
    line_id: makeId(),
    product_id: product.id,
    sku: product.sku,
    name: product.name,
    quantity: 1,
    unit_price: product.sale_price || 0,
    discount_percent: 0,
  },
];

export const withLineIds = (cart, makeId = generateId) =>
  (Array.isArray(cart) ? cart : []).map((l) => (l.line_id ? l : { ...l, line_id: makeId() }));

export function quantitiesByProduct(cart) {
  const map = new Map();
  for (const l of cart) {
    const prev = map.get(l.product_id);
    const need = Math.round(((prev?.need || 0) + l.quantity) * 1000) / 1000;
    map.set(l.product_id, { product_id: l.product_id, name: l.name, need });
  }
  return [...map.values()];
}

export const countProducts = (cart) => new Set((cart || []).map((l) => l.product_id)).size;
