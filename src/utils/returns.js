// حسابات المرتجع — نفس منطق record_invoice_return على السيرفر.

// مرتجعات شاشة الفواتير القديمة لم تكن تسجل returned_quantity، لكنها موجودة في حركات المخزون.
function legacyReturnedByProduct(inv, movements) {
  const prefix = `مرتجع فاتورة ${inv.invoice_number} — `;
  const since = String(inv.created_at || "").slice(0, 10);
  const out = {};
  (movements || []).forEach((m) => {
    if (m.reference_type !== "return" || m.reference_id || !(m.notes || "").startsWith(prefix)) return;
    if (since && String(m.created_at || "").slice(0, 10) < since) return;
    out[m.product_id] = (out[m.product_id] || 0) + (+m.quantity || 0);
  });
  return out;
}

// الكمية المتبقية القابلة للإرجاع لكل بند: { itemId: qty }
export function remainingQtys(inv, movements) {
  const legacy = legacyReturnedByProduct(inv, movements);
  const out = {};
  (inv.items || []).forEach((it) => {
    let left = Math.max(0, (+it.quantity || 0) - (+it.returned_quantity || 0));
    const used = Math.min(left, legacy[it.product_id] || 0);
    if (used) {
      legacy[it.product_id] -= used;
      left -= used;
    }
    out[it.id] = left;
  });
  return out;
}

export const hasReturns = (inv, movements) => {
  const left = remainingQtys(inv, movements);
  return (inv.items || []).some((it) => left[it.id] < it.quantity);
};

// الإجماليات بعد المرتجع: الخصم يتوزع بالنسبة، والضريبة على الصافي.
export function computeReturn(inv, qtys) {
  const gross = (inv.items || []).reduce((s, it) => {
    const unit = it.quantity > 0 ? it.total_price / it.quantity : 0;
    return s + (+qtys[it.id] || 0) * unit;
  }, 0);
  const oldSubtotal = +(inv.subtotal ?? inv.total_amount) || 0;
  let subtotal = Math.max(0, oldSubtotal - gross);
  if (subtotal < 0.005) subtotal = 0;
  const discount_amount =
    oldSubtotal > 0 ? Math.round((((+inv.discount_amount || 0) * subtotal) / oldSubtotal) * 100) / 100 : 0;
  const tax_amount = (subtotal - discount_amount) * ((+inv.tax_rate || 0) / 100);
  const total_amount = subtotal - discount_amount + tax_amount;
  return { subtotal, discount_amount, tax_amount, total_amount, value: inv.total_amount - total_amount };
}
