export const PAYMENT_METHOD_ORDER = [
  "cash",
  "vodafone_cash",
  "instapay",
  "bank_transfer",
  "check",
  "card",
  "other",
];

const emptyRow = () => ({
  received: 0,
  paid: 0,
  vouchersIn: 0,
  vouchersOut: 0,
  expenses: 0,
  advances: 0,
  net: 0,
  count: 0,
});

export function summarizeByMethod(data, inRange) {
  const invById = new Map((data.invoices || []).map((i) => [i.id, i]));
  const rows = {};
  const row = (m) => (rows[m || "cash"] ||= emptyRow());

  for (const p of data.payments || []) {
    if (!inRange(p.payment_date)) continue;
    if (p.method === "other") continue;
    const inv = p.invoice_id ? invById.get(p.invoice_id) : null;
    let incoming;
    if (inv) incoming = inv.type === "sale";
    else if (p.party_type === "supplier") incoming = false;
    else incoming = true;
    const r = row(p.method);
    if (incoming) r.received += p.amount || 0;
    else r.paid += p.amount || 0;
    r.count++;
  }
  for (const v of data.cash_vouchers || []) {
    if (!inRange(v.voucher_date)) continue;
    const r = row(v.method);
    if (v.type === "receipt") r.vouchersIn += v.amount || 0;
    else r.vouchersOut += v.amount || 0;
    r.count++;
  }
  for (const e of data.expenses || []) {
    if (!inRange(e.expense_date)) continue;
    const r = row(e.method);
    r.expenses += e.amount || 0;
    r.count++;
  }
  for (const a of data.advances || []) {
    if (!inRange(a.advance_date)) continue;
    const r = row(a.method);
    r.advances += a.amount || 0;
    r.count++;
  }
  for (const r of Object.values(rows)) {
    r.net = r.received + r.vouchersIn - r.paid - r.vouchersOut - r.expenses - r.advances;
  }
  return Object.entries(rows).sort(
    (a, b) => PAYMENT_METHOD_ORDER.indexOf(a[0]) - PAYMENT_METHOD_ORDER.indexOf(b[0])
  );
}
