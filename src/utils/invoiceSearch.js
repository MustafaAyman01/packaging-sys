// بحث فواتير البيع (للمرتجعات) برقم الفاتورة أو باسم/كود أي منتج جواها.
// بيرجّع [{ inv, byNumber, matchedProducts }] — الأحدث الأول، وبحد أقصى `limit` نتيجة.
export function searchSaleInvoices(invoices, products, query, limit = 12) {
  const q = (query || "").trim().toLowerCase();
  if (!q) return [];
  const productById = new Map((products || []).map((p) => [p.id, p]));
  return (invoices || [])
    .filter((i) => i.type === "sale" && i.status !== "cancelled")
    .map((inv) => {
      const byNumber = (inv.invoice_number || "").toLowerCase().includes(q);
      const matchedProducts = [
        ...new Set(
          (inv.items || [])
            .map((it) => productById.get(it.product_id))
            .filter((p) => p && ((p.name || "").toLowerCase().includes(q) || (p.sku || "").toLowerCase().includes(q)))
            .map((p) => p.name)
        ),
      ];
      return { inv, byNumber, matchedProducts };
    })
    .filter((r) => r.byNumber || r.matchedProducts.length > 0)
    .sort(
      (a, b) =>
        (b.inv.invoice_date || "").localeCompare(a.inv.invoice_date || "") ||
        (b.inv.invoice_number || "").localeCompare(a.inv.invoice_number || "")
    )
    .slice(0, limit);
}
