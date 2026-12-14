// منطق سطور سلة نقطة البيع. كل سطر ليه line_id مستقل لأن نفس المنتج ممكن يتكرر.
import { generateId } from "./format.js";

// أي إضافة (مسح أو اختيار يدوي) = سطر جديد بكمية 1، من غير دمج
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
