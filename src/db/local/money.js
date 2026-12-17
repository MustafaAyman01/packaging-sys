import {
  assertUnlocked,
  fail,
  getActor,
  getOpenSession,
  localDay,
  logActivity,
  newId,
  normalizeMethod,
  now,
  num,
  stampMoneyRow,
} from "./shared.js";

export async function recordPayment(db, args) {
  const key = args.p_idempotency_key || fail("p_idempotency_key is required");
  const existing = await db.payments.where("idempotency_key").equals(key).toArray();
  if (existing.length) return { status: "already_applied", payments: existing };
  const method = normalizeMethod(args.p_method);
  const amount = num(args.p_amount);
  if (!(amount > 0)) fail("مبلغ الدفعة لازم يكون أكبر من صفر");
  const { p_party_type: partyType = null, p_party_id: partyId = null } = args;
  const allocations = args.p_allocations || [];
  const allocated = num(allocations.reduce((s, a) => s + +a.amount, 0));
  if (allocated > amount + 0.01) fail("المبلغ الموزّع أكبر من مبلغ الدفعة");
  const unapplied = num(amount - allocated);
  if (unapplied > 0.01 && !partyType) fail("مبلغ غير مخصص لفاتورة يتطلب تحديد العميل/المورد");
  if (partyType) {
    const table = partyType === "client" ? db.clients : db.suppliers;
    if (!(await table.get(partyId || ""))) fail("العميل/المورد غير موجود");
  }

  const rows = [];
  const add = async (row) => {
    const payment = await stampMoneyRow(db, {
      payment_date: args.p_payment_date || localDay(),
      method,
      reference_number: args.p_reference_number || "",
      notes: args.p_notes || "",
      party_type: partyType,
      party_id: partyId,
      idempotency_key: rows.length ? `${key}:${rows.length}` : key,
      ...row,
    });
    await db.payments.add(payment);
    await logActivity(db, "create", "payments", payment.id, `دفعة بمبلغ ${payment.amount}`);
    rows.push(payment);
  };

  for (const allocation of allocations) {
    const value = num(allocation.amount);
    if (!(value > 0)) fail("مبلغ التوزيع لازم يكون أكبر من صفر");
    const invoice = await db.invoices.get(allocation.invoice_id);
    if (!invoice) fail("الفاتورة غير موجودة");
    if (invoice.status === "cancelled") fail("لا يمكن تسجيل دفعة على فاتورة ملغاة");
    const owner = partyType === "client" ? invoice.client_id : invoice.supplier_id;
    const type = partyType === "client" ? "sale" : "purchase";
    if (partyType && (invoice.type !== type || owner !== partyId)) fail("الفاتورة لا تخص هذا الطرف");
    const paid = num((invoice.paid_amount || 0) + value);
    if (paid > invoice.total_amount + 0.01) fail("الدفعة أكبر من المتبقي على الفاتورة");
    await add({ id: allocation.id || newId(), invoice_id: invoice.id, amount: value });
    await db.invoices.update(invoice.id, {
      paid_amount: Math.min(paid, invoice.total_amount),
      status: paid >= invoice.total_amount - 0.01 ? "paid" : "partial",
      updated_at: now(),
    });
  }
  if (unapplied > 0.01) {
    await add({
      id: newId(),
      invoice_id: null,
      amount: unapplied,
      notes: `${args.p_notes || ""} (مقدم غير مخصص لفاتورة)`.trim(),
    });
  }
  return { status: "applied", payments: rows };
}

async function paymentContext(db, id) {
  const payment = await db.payments.get(id);
  if (!payment) fail("الدفعة غير موجودة");
  await assertUnlocked(db, payment);
  const invoice = payment.invoice_id ? await db.invoices.get(payment.invoice_id) : null;
  if (invoice?.status === "cancelled") fail("لا يمكن تعديل أو حذف دفعة على فاتورة ملغاة");
  return { payment, invoice };
}

async function applyPaid(db, invoice, paid) {
  if (!invoice) return;
  const value = Math.max(0, Math.min(num(paid), invoice.total_amount));
  const status = value >= invoice.total_amount - 0.01 ? "paid" : value > 0 ? "partial" : "draft";
  await db.invoices.update(invoice.id, { paid_amount: value, status, updated_at: now() });
}

export async function updatePayment(db, args) {
  const { payment, invoice } = await paymentContext(db, args.p_payment_id);
  const amount = num(args.p_amount);
  if (!(amount > 0)) fail("مبلغ الدفعة لازم يكون أكبر من صفر");
  const paid = invoice ? num((invoice.paid_amount || 0) - payment.amount + amount) : 0;
  if (invoice && paid > invoice.total_amount + 0.01) fail("المبلغ الجديد يتجاوز المتبقي على الفاتورة");
  const updated = {
    ...payment,
    amount,
    payment_date: args.p_payment_date || payment.payment_date,
    method: normalizeMethod(args.p_method),
    reference_number: args.p_reference_number ?? payment.reference_number,
    notes: args.p_notes ?? payment.notes,
  };
  await db.payments.put(updated);
  await applyPaid(db, invoice, paid);
  await logActivity(db, "update", "payments", payment.id, invoice?.invoice_number || "دفعة", {
    old: { amount: payment.amount, method: payment.method, payment_date: payment.payment_date },
    new: { amount, method: updated.method, payment_date: updated.payment_date },
  });
  return { status: "updated", payment: updated };
}

export async function deletePayment(db, { p_payment_id }) {
  const { payment, invoice } = await paymentContext(db, p_payment_id);
  await db.payments.delete(payment.id);
  await applyPaid(db, invoice, (invoice?.paid_amount || 0) - payment.amount);
  await logActivity(db, "delete", "payments", payment.id, invoice?.invoice_number || "دفعة", {
    old: { amount: payment.amount, method: payment.method, payment_date: payment.payment_date },
  });
  return { status: "deleted" };
}

export async function openSession(db, { p_opening_balance, p_notes }) {
  if (await getOpenSession(db)) fail("يوجد بالفعل جلسة خزنة مفتوحة");
  const closed = await db.cash_sessions.where("status").equals("closed").sortBy("closed_at");
  const last = closed.at(-1)?.actual_closing_balance;
  const opening = p_opening_balance ?? last;
  if (opening == null || !(opening >= 0)) fail("أدخل رصيد افتتاحي صحيح");
  const differs = last != null && Math.abs(opening - last) >= 0.01;
  const session = {
    id: newId(),
    status: "open",
    opened_at: now(),
    opened_by: getActor(),
    opening_balance: opening,
    notes: differs
      ? `${p_notes || ""} ⚠️ افتتاحي يدوي ${opening} يختلف عن آخر إقفال ${last}`.trim()
      : p_notes || null,
  };
  await db.cash_sessions.add(session);
  await logActivity(db, "create", "cash_sessions", session.id, `فتح جلسة خزنة برصيد ${opening}`);
  return session;
}

export async function sessionSummary(db, { p_session_id }) {
  const session = await db.cash_sessions.get(p_session_id);
  if (!session) fail("جلسة الخزنة غير موجودة");
  const closed = await db.cash_sessions.where("status").equals("closed").toArray();
  const previous = closed
    .filter((s) => s.id !== session.id && s.closed_at <= session.opened_at)
    .map((s) => s.closed_at)
    .sort()
    .at(-1);
  const start = previous || session.opened_at;
  const end = session.closed_at || "9999";
  const inSession = (row) =>
    row.cash_session_id
      ? row.cash_session_id === session.id
      : row.created_at >= start && row.created_at < end;

  const totals = {
    cash_in_payments: 0,
    cash_out_payments: 0,
    cash_in_vouchers: 0,
    cash_out_vouchers: 0,
    cash_expenses: 0,
    cash_salaries: 0,
    cash_advances: 0,
  };
  const nonCash = {};
  const count = (row, field, signed) => {
    const method = row.method || "cash";
    if (method === "cash") totals[field] = num(totals[field] + +row.amount);
    else if (method !== "other") nonCash[method] = num((nonCash[method] || 0) + signed);
  };

  for (const p of (await db.payments.toArray()).filter(inSession)) {
    const invoice = p.invoice_id ? await db.invoices.get(p.invoice_id) : null;
    const incoming = invoice ? invoice.type === "sale" : p.party_type === "client";
    if (!invoice && !p.party_type) continue;
    count(p, incoming ? "cash_in_payments" : "cash_out_payments", incoming ? +p.amount : -p.amount);
  }
  for (const v of (await db.cash_vouchers.toArray()).filter(inSession)) {
    const incoming = v.type === "receipt";
    count(v, incoming ? "cash_in_vouchers" : "cash_out_vouchers", incoming ? +v.amount : -v.amount);
  }
  for (const e of (await db.expenses.toArray()).filter(inSession)) {
    count(e, e.category === "رواتب" ? "cash_salaries" : "cash_expenses", -e.amount);
  }
  for (const a of (await db.advances.toArray()).filter(inSession)) count(a, "cash_advances", -a.amount);

  return {
    session_id: session.id,
    status: session.status,
    window_start: start,
    opening_balance: session.opening_balance,
    ...totals,
    non_cash_net: nonCash,
    expected_balance: num(
      session.opening_balance +
        totals.cash_in_payments -
        totals.cash_out_payments +
        totals.cash_in_vouchers -
        totals.cash_out_vouchers -
        totals.cash_expenses -
        totals.cash_salaries -
        totals.cash_advances
    ),
  };
}

export async function closeSession(db, { p_session_id, p_actual_closing_balance, p_notes }) {
  const session = await db.cash_sessions.get(p_session_id);
  if (!session) fail("جلسة الخزنة غير موجودة");
  if (session.status === "closed") return { status: "already_closed", session };
  const { expected_balance } = await sessionSummary(db, { p_session_id });
  const updated = {
    ...session,
    status: "closed",
    closed_at: now(),
    closed_by: getActor(),
    expected_closing_balance: expected_balance,
    actual_closing_balance: p_actual_closing_balance,
    difference: num(p_actual_closing_balance - expected_balance),
    notes: p_notes,
  };
  await db.cash_sessions.put(updated);
  await logActivity(
    db,
    "update",
    "cash_sessions",
    session.id,
    `إقفال جلسة خزنة — المتوقع: ${expected_balance} والفعلي: ${p_actual_closing_balance}`
  );
  return { status: "closed", session: updated };
}
