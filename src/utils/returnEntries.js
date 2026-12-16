// عناصر المرتجعات لعرضها في شاشة الفواتير — قراءة فقط: لا تغيّر أرصدة ولا مخزون ولا كشف حساب.
//
// مصدرين:
// 1) data.invoice_returns (السحابة): القيمة الصافية المحفوظة، والبنود من حركات المخزون بـ reference_id.
// 2) المرتجعات القديمة / وضع بدون Supabase: مفيش سجل مرتجع، بس حركات مخزون
//    ملاحظتها «مرتجع فاتورة <رقم> — <تاريخ> (<صنف>)». كل (فاتورة + تاريخ) = عنصر واحد.

const LEGACY_NOTE = /^(مرتجع فاتورة (.+?) — .*?) \(/;
const day = (v) => String(v || "").slice(0, 10);
const round2 = (n) => Math.round(n * 100) / 100;

// سعر الوحدة من بند الفاتورة — بس لو كل بنود الصنف بنفس السعر (الحركة مش بتحدد أنهي بند).
function unitPriceOf(inv, productId) {
  const prices = (inv.items || [])
    .filter((it) => it.product_id === productId && it.quantity > 0)
    .map((it) => round2(it.total_price / it.quantity));
  return prices.length && prices.every((p) => p === prices[0]) ? prices[0] : null;
}

function toLine(inv, productById, m, unitPrice) {
  const item = (inv.items || []).find((it) => it.product_id === m.product_id);
  const quantity = +m.quantity || 0;
  return {
    name: productById.get(m.product_id)?.name || item?.product_name || "صنف محذوف",
    quantity,
    unit_price: unitPrice,
    total_price: unitPrice === null ? null : round2(unitPrice * quantity),
  };
}

export function buildReturnEntries(data) {
  const invoices = data.invoices || [];
  const invoiceById = new Map(invoices.map((i) => [i.id, i]));
  const invoiceByNumber = new Map(invoices.map((i) => [i.invoice_number, i]));
  const productById = new Map((data.products || []).map((p) => [p.id, p]));

  const movementsByReturn = new Map();
  const legacyGroups = new Map();
  (data.stock_movements || []).forEach((m) => {
    if (m.reference_type !== "return") return;
    if (m.reference_id) {
      if (!movementsByReturn.has(m.reference_id)) movementsByReturn.set(m.reference_id, []);
      movementsByReturn.get(m.reference_id).push(m);
      return;
    }
    const match = LEGACY_NOTE.exec(m.notes || "");
    const inv = match && invoiceByNumber.get(match[2]);
    // حركة أقدم من الفاتورة تخص فاتورة محذوفة كان ليها نفس الرقم
    if (!inv || (inv.created_at && day(m.created_at) < day(inv.created_at))) return;
    if (!legacyGroups.has(match[1])) legacyGroups.set(match[1], { inv, movements: [] });
    legacyGroups.get(match[1]).movements.push(m);
  });

  const base = (inv) => ({
    invoice: inv,
    type: inv.type,
    party_id: inv.type === "sale" ? inv.client_id : inv.supplier_id,
  });

  const entries = [];
  (data.invoice_returns || []).forEach((r) => {
    const inv = invoiceById.get(r.invoice_id);
    if (!inv) return;
    entries.push({
      ...base(inv),
      id: r.id,
      created_at: r.created_at || "",
      date: day(r.created_at),
      reason: r.reason || "",
      value: +r.total_amount || 0,
      estimated: false,
      lines: (movementsByReturn.get(r.id) || []).map((m) =>
        toLine(inv, productById, m, unitPriceOf(inv, m.product_id))
      ),
    });
  });

  legacyGroups.forEach(({ inv, movements }, key) => {
    // unit_cost في الحركة القديمة = سعر البند بعد خصمه؛ خصم وضريبة الفاتورة نسبتهم = الإجمالي / الفرعي
    const lines = movements.map((m) =>
      toLine(inv, productById, m, +m.unit_cost > 0 ? +m.unit_cost : unitPriceOf(inv, m.product_id))
    );
    const gross = lines.reduce((s, l) => s + (l.total_price || 0), 0);
    const ratio = +inv.subtotal > 0 ? inv.total_amount / inv.subtotal : 1 + (+inv.tax_rate || 0) / 100;
    entries.push({
      ...base(inv),
      id: `legacy:${key}`,
      created_at: movements[0].created_at || "",
      date: day(movements[0].created_at),
      reason: "",
      value: round2(gross * ratio),
      estimated: true,
      lines,
    });
  });

  // ترقيم مرتجعات كل فاتورة بالترتيب الزمني
  entries.sort((a, b) => a.created_at.localeCompare(b.created_at));
  const counts = new Map();
  entries.forEach((e) => {
    const n = (counts.get(e.invoice.id) || 0) + 1;
    counts.set(e.invoice.id, n);
    e.number = `RET-${e.invoice.invoice_number}-${n}`;
  });
  return entries;
}
