import { printInvoice } from "./printInvoice";
import { printReceipt } from "./printReceipt";

// مقاسات الطباعة المتاحة لفواتير البيع والشراء: "a4" (القالب الكامل) أو "receipt" (إيصال حراري 80mm).
// طبقة عرض فقط: بتحوّل بيانات الفاتورة المعروضة لشكل القالب المطلوب، بدون أي حفظ أو استعلام.
export function printInvoiceBySize(inv, data, org, size = "a4") {
  if (size !== "receipt") return printInvoice(inv, data, org);
  const items = (inv.items || []).map((item) => {
    const prod = data.products.find((p) => p.id === item.product_id);
    return {
      name: item.product_name || prod?.name || "—",
      quantity: item.quantity,
      unit_price: item.unit_price,
      total_price: item.quantity * item.unit_price * (1 - (item.discount_percent || 0) / 100),
    };
  });
  return printReceipt(inv, items, org);
}
