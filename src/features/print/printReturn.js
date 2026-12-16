import { fc, fd } from "../../utils/format";
import { esc } from "./escape";

// طباعة إشعار مرتجع (A4). entry من buildReturnEntries.
export function printReturn(entry, partyName, org) {
  const w = window.open("", "_blank", "width=800,height=900");
  if (!w) return;
  const isSale = entry.type === "sale";
  const title = isSale ? "إشعار مرتجع بيع" : "إشعار مرتجع شراء";
  const rows = entry.lines
    .map(
      (l) => `<tr><td>${esc(l.name)}</td><td>${l.quantity.toLocaleString("en-EG")}</td>
<td>${l.unit_price === null ? "—" : fc(l.unit_price)}</td><td>${l.total_price === null ? "—" : fc(l.total_price)}</td></tr>`
    )
    .join("");
  w.document.write(`<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
<meta charset="utf-8">
<title>${title} ${esc(entry.number)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: Tahoma, Arial, sans-serif; color: #000; font-size: 13px; }
  h1 { font-size: 20px; margin: 4px 0 16px; }
  table { width: 100%; border-collapse: collapse; margin: 14px 0; }
  th, td { border: 1px solid #999; padding: 6px 8px; text-align: right; }
  .total { font-size: 17px; font-weight: 800; }
  .note { font-size: 11px; color: #555; }
</style>
</head>
<body>
  <div>${esc(org?.name_ar || org?.name || "")}${org?.phone ? ` — ${esc(org.phone)}` : ""}</div>
  <h1>${title}</h1>
  <div>رقم المرجع: ${esc(entry.number)}</div>
  <div>الفاتورة الأصلية: ${esc(entry.invoice.invoice_number)} (${fd(entry.invoice.invoice_date)})</div>
  <div>${isSale ? "العميل" : "المورد"}: ${esc(partyName || "—")}</div>
  <div>تاريخ المرتجع: ${fd(entry.date)}</div>
  ${entry.reason ? `<div>السبب: ${esc(entry.reason)}</div>` : ""}
  ${rows ? `<table><thead><tr><th>الصنف</th><th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead><tbody>${rows}</tbody></table>` : ""}
  <div class="total">قيمة المرتجع: ${fc(entry.value)}${entry.estimated ? " (تقديرية)" : ""}</div>
  ${rows ? `<div class="note">أسعار البنود قبل خصم وضريبة الفاتورة، وبنود الخدمات غير المرتبطة بالمخزون لا تظهر في الجدول.</div>` : ""}
  <script>window.onload=()=>{ setTimeout(()=>window.print(),400); }<\/script>
</body>
</html>`);
  w.document.close();
}
