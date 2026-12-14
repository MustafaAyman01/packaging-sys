// المصروفات العامة المسجلة لأمر تصنيع: بالربط المباشر، ثم بمطابقة دقيقة للمصروفات القديمة.
export function findOrderExpenses(order, expenses, orders) {
  const ids = new Set();
  expenses.forEach((e) => {
    if (e.manufacturing_order_id === order.id) ids.add(e.id);
  });
  const sharedNumber = (orders || []).some((o) => o.id !== order.id && o.order_number === order.order_number);
  if (sharedNumber) return ids; // لا يمكن تحديد صاحب المصروف القديم بأمان
  (order.expense_items || [])
    .filter((it) => !it.toContractor)
    .forEach((it) => {
      const match = expenses.find(
        (e) =>
          !ids.has(e.id) &&
          !e.manufacturing_order_id &&
          e.category === "تصنيع" &&
          e.title === `${it.title} — أمر تصنيع ${order.order_number}` &&
          +e.amount === +it.amount &&
          String(e.expense_date || "") >= String(order.order_date || "")
      );
      if (match) ids.add(match.id);
    });
  return ids;
}
