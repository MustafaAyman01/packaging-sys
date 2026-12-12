import { fc, fd, today } from "../../utils/format";
import { esc } from "./escape";

// كشف الحساب — لازم الرصيد النهائي فيه يساوي getPartyBalance (utils/balance.js) بالظبط.
// المرتجع بيقلل total_amount في الفاتورة نفسها ويحوّل أي زيادة مدفوعة لرد نقدي (سند) أو لرصيد دائن (دفعة "other")،
// فلو عرضنا الفاتورة بإجماليها المعدّل + كل صفوف الدفعات كان الرصيد بيتحسب غلط (الزيادة بتتعد مرتين).
// عشان كده الكشف بيعرض: الفاتورة بقيمتها الأصلية، المرتجع كسطر مستقل، الدفعات، وسطر "تسوية" لأي فرق بين
// مجموع صفوف الدفعات المربوطة بالفاتورة وpaid_amount الحالي (رد نقدي أو رصيد محوّل).
export function buildStatementEntries(party, partyType, data) {
  // partyType: "client" -> sale invoices, "supplier" -> purchase invoices
  const invType = partyType === "client" ? "sale" : "purchase";
  const idField = partyType === "client" ? "client_id" : "supplier_id";
  const invoices = data.invoices.filter(
    (i) => i[idField] === party.id && i.type === invType && i.status !== "cancelled"
  );
  const invoiceIds = new Set(invoices.map((i) => i.id));
  const returnsByInvoice = {};
  (data.invoice_returns || []).forEach((r) => {
    if (!invoiceIds.has(r.invoice_id)) return;
    (returnsByInvoice[r.invoice_id] = returnsByInvoice[r.invoice_id] || []).push(r);
  });
  const linkedPayments = data.payments.filter((p) => invoiceIds.has(p.invoice_id));
  const unapplied = data.payments.filter(
    (p) => !p.invoice_id && p.party_type === partyType && p.party_id === party.id
  );
  const round2 = (n) => Math.round(n * 100) / 100;
  const dayOf = (v) => (v ? String(v).slice(0, 10) : "");
  const ORDER = { invoice: 0, return: 1, payment: 2, adjustment: 3 };
  const entries = [];
  invoices.forEach((inv) => {
    const rets = returnsByInvoice[inv.id] || [];
    const returnedValue = rets.reduce((s, r) => s + (r.total_amount || 0), 0);
    const original = round2(inv.total_amount + returnedValue);
    entries.push({
      date: inv.invoice_date,
      type: "invoice",
      label: `فاتورة ${inv.invoice_number}`,
      debit: invType === "sale" ? original : 0, // عليه (مدين) — مستحق منه
      credit: invType === "purchase" ? original : 0, // عليه (دائن) — مستحق له
      ref: inv,
    });
    rets.forEach((r) => {
      entries.push({
        date: dayOf(r.created_at) || inv.invoice_date,
        type: "return",
        label: `مرتجع — فاتورة ${inv.invoice_number}${r.reason ? ` (${r.reason})` : ""}`,
        debit: invType === "purchase" ? r.total_amount : 0,
        credit: invType === "sale" ? r.total_amount : 0,
        ref: r,
      });
    });
    const myPays = linkedPayments.filter((p) => p.invoice_id === inv.id);
    const paysSum = myPays.reduce((s, p) => s + p.amount, 0);
    const adj = round2(paysSum - inv.paid_amount);
    if (Math.abs(adj) >= 0.01) {
      const lastDate =
        [...rets.map((r) => dayOf(r.created_at)), ...myPays.map((p) => p.payment_date), inv.invoice_date]
          .filter(Boolean)
          .sort()
          .pop() || inv.invoice_date;
      // adj > 0: مدفوعات مسجلة أكتر من المحسوب على الفاتورة (رد نقدي أو تحويل زيادة لرصيد) → بتزوّد الرصيد المستحق
      entries.push({
        date: lastDate,
        type: "adjustment",
        label: `تسوية مدفوعات — فاتورة ${inv.invoice_number} (رد نقدي/رصيد محوّل بعد مرتجع أو تعديل)`,
        debit: invType === "sale" ? Math.max(adj, 0) : Math.max(-adj, 0),
        credit: invType === "sale" ? Math.max(-adj, 0) : Math.max(adj, 0),
        ref: inv,
      });
    }
    myPays.forEach((p) => {
      entries.push({
        date: p.payment_date,
        type: "payment",
        label: `دفعة ${invType === "sale" ? "محصّلة" : "مدفوعة"} — فاتورة ${inv.invoice_number}`,
        debit: invType === "purchase" ? p.amount : 0,
        credit: invType === "sale" ? p.amount : 0,
        ref: p,
      });
    });
  });
  unapplied.forEach((p) => {
    entries.push({
      date: p.payment_date,
      type: "payment",
      label: `دفعة ${invType === "sale" ? "محصّلة" : "مدفوعة"} — ${
        p.method === "other" && /مرتجع/.test(p.notes || "") ? "رصيد ناتج عن مرتجع" : "مقدم غير مخصص لفاتورة"
      }`,
      debit: invType === "purchase" ? p.amount : 0,
      credit: invType === "sale" ? p.amount : 0,
      ref: p,
    });
  });
  entries.sort(
    (a, b) => (a.date || "").localeCompare(b.date || "") || (ORDER[a.type] ?? 9) - (ORDER[b.type] ?? 9)
  );
  let running = 0;
  entries.forEach((e) => {
    // للعميل: الفاتورة (مدين) بتزوّد المستحق منه، والدفعة (دائن) بتقلله.
    // للمورد: الفاتورة (دائن) بتزوّد اللي علينا ليه، والدفعة (مدين) بتقلله —
    // يعني الاتجاه هنا عكس العميل، فلازم نعكس المعادلة عشان "الرصيد" يفضل معناه
    // ثابت: موجب = مستحق منه/عليه، سالب = هو اللي له رصيد عندنا (دفع بزيادة).
    running += invType === "sale" ? e.debit - e.credit : e.credit - e.debit;
    e.balance = Math.round(running * 100) / 100;
  });
  return entries;
}
export function printStatement(party, partyType, entries, org) {
  const title = partyType === "client" ? "كشف حساب عميل" : "كشف حساب مورد";
  const finalBalance = entries.length ? entries[entries.length - 1].balance : 0;
  const rows = entries
    .map(
      (e) => `<tr>
    <td>${fd(e.date)}</td>
    <td>${esc(e.label)}</td>
    <td style="text-align:center">${e.debit > 0 ? fc(e.debit) : "—"}</td>
    <td style="text-align:center">${e.credit > 0 ? fc(e.credit) : "—"}</td>
    <td style="text-align:center;font-weight:700">${fc(e.balance)}</td>
  </tr>`
    )
    .join("");
  const w = window.open("", "_blank");
  w.document.write(`<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>${title} - ${esc(party.name)}</title>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&display=swap" rel="stylesheet">
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:'IBM Plex Sans Arabic',sans-serif;direction:rtl;background:#fff;color:#1a1814;font-size:13px;padding:14mm}
h1{font-size:20px;margin-bottom:4px}
.sub{color:#6b6456;font-size:12px;margin-bottom:16px}
table{width:100%;border-collapse:collapse;font-size:12.5px}
th{background:#1a1814;color:#fff;padding:8px 10px;text-align:right;font-weight:500}
td{padding:8px 10px;border-bottom:1px solid #e5e1d8}
.final{margin-top:14px;text-align:left;font-size:15px;font-weight:700}
.print-btn{position:fixed;bottom:20px;left:20px;background:#A9743E;color:#fff;border:none;padding:10px 20px;border-radius:8px;font-size:14px;cursor:pointer;font-weight:600}
@media print{.print-btn{display:none}}
</style></head><body>
<button class="print-btn" onclick="window.print()">🖨️ طباعة</button>
<h1>${title}: ${esc(party.name)}</h1>
<div class="sub">${esc(org?.name_ar || org?.name || "مصنع الملابس")} — تاريخ الطباعة: ${fd(today())}</div>
<table><thead><tr><th>التاريخ</th><th>البيان</th><th>مدين</th><th>دائن</th><th>الرصيد</th></tr></thead>
<tbody>${rows}</tbody></table>
<div class="final">الرصيد النهائي: ${fc(Math.abs(finalBalance))} ${
    finalBalance > 0.01
      ? partyType === "client"
        ? "(مستحق من العميل)"
        : "(مستحق له)"
      : finalBalance < -0.01
      ? partyType === "client"
        ? "(له رصيد لدينا)"
        : "(لنا رصيد عنده)"
      : ""
  }</div>
<script>window.onload=()=>{ setTimeout(()=>window.print(),400); }<\/script>
</body></html>`);
  w.document.close();
}
