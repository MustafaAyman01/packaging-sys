// دوال مساعدة صغيرة لمسارات الفواتير/الدفعات (منطق عرض فقط — الحساب الفعلي على السيرفر).
import { isWalkInClient, getWalkInClientIds, isWalkInInvoice } from "./walkIn.js";

const round2 = (n) => Math.round((+n || 0) * 100) / 100;

// المبلغ الذي يُسجَّل كدفعة أولية عند إنشاء فاتورة حسب حالة الفورم
export function resolveInitialPayment(form, totalAmount) {
  if (form.status === "paid") return round2(totalAmount);
  if (form.status === "partial") return round2(Math.min(Math.max(+form.paid_amount || 0, 0), totalAmount));
  return 0;
}

// بنود الـ RPC: بدون حقول العرض (product_name...) وبأرقام صريحة
export const toRpcItems = (items) =>
  (items || [])
    .filter((i) => i.product_id)
    .map((i) => ({
      id: i.id,
      product_id: i.product_id,
      quantity: +i.quantity || 0,
      unit_price: +i.unit_price || 0,
      discount_percent: +i.discount_percent || 0,
    }));

// بيع آجل/جزئي على «عميل نقدي» ممنوع (يخفي دينًا لا يظهر في المديونيات)
export const isWalkInCreditSale = ({ type, client, total, paid }) =>
  type === "sale" && isWalkInClient(client) && (+total || 0) - (+paid || 0) > 0.01;

// الدالة غير موجودة في السيرفر (قبل تطبيق الـ migration)
export const isMissingRpc = (error) =>
  !!error && (error.code === "PGRST202" || /could not find the function/i.test(error.message || ""));

// فواتير بيع على «عميل نقدي» عليها متبقٍ (دين قديم مخفي من المديونيات) — للتنبيه والتحصيل
export function walkInOutstanding(data) {
  const ids = getWalkInClientIds(data);
  const rows = (data.invoices || []).filter(
    (i) =>
      isWalkInInvoice(i, ids) &&
      i.status !== "cancelled" &&
      (+i.total_amount || 0) - (+i.paid_amount || 0) > 0.01
  );
  return {
    rows,
    count: rows.length,
    total: round2(rows.reduce((s, i) => s + (+i.total_amount || 0) - (+i.paid_amount || 0), 0)),
  };
}
