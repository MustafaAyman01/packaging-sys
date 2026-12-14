// منطق سطور سلة نقطة البيع. كل سطر ليه line_id مستقل لأن نفس المنتج ممكن يتكرر.
import { generateId } from "./format.js";

const newLine = (product, quantity, makeId) => ({
  line_id: makeId(),
  product_id: product.id,
  sku: product.sku,
  name: product.name,
  quantity,
  unit_price: product.sale_price || 0,
  discount_percent: 0,
});

// المسح: كل عملية = سطر جديد
export const addScannedLine = (cart, product, makeId = generateId) => [...cart, newLine(product, 1, makeId)];

// الاختيار اليدوي: السلوك القديم (زيادة 1) لكن على آخر سطر للمنتج بس
export function addManualLine(cart, product, makeId = generateId) {
  const last = cart.findLast((l) => l.product_id === product.id);
  if (!last) return [...cart, newLine(product, 0, makeId)];
  return cart.map((l) =>
    l === last ? { ...l, quantity: Math.round((l.quantity + 1) * 1000) / 1000, qtyText: undefined } : l
  );
}

// المسودات والبيعات المعلّقة القديمة ما فيهاش line_id
export const withLineIds = (cart, makeId = generateId) =>
  (Array.isArray(cart) ? cart : []).map((l) => (l.line_id ? l : { ...l, line_id: makeId() }));

// إجمالي المطلوب لكل منتج عبر كل السطور (لفحص المخزون)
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
