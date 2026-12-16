import { isWalkInClient, getWalkInClientIds, isWalkInInvoice } from "./walkIn.js";

const round2 = (n) => Math.round((+n || 0) * 100) / 100;

export function resolveInitialPayment(form, totalAmount) {
  if (form.status === "paid") return round2(totalAmount);
  if (form.status === "partial") return round2(Math.min(Math.max(+form.paid_amount || 0, 0), totalAmount));
  return 0;
}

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

export const isWalkInCreditSale = ({ type, client, total, paid }) =>
  type === "sale" && isWalkInClient(client) && (+total || 0) - (+paid || 0) > 0.01;

export const isMissingRpc = (error) =>
  !!error && (error.code === "PGRST202" || /could not find the function/i.test(error.message || ""));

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
