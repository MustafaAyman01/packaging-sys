export const isReturnRefundVoucher = (v) =>
  /^مرتجع فاتورة/.test(v.party_name || "") && /رد نقدي من الخزنة/.test(v.notes || "");

export const sumAdvanceDeductions = (salaryPayments, predicate = () => true) =>
  (salaryPayments || []).filter(predicate).reduce((s, sp) => s + (sp.advance_deduction || 0), 0);
