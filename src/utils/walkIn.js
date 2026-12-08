// "العميل السريع / النقدي" (Walk-in): بيتولد تلقائي من شاشة البيع السريع (POS).
// مش عميل حقيقي ليه كشف حساب — فبيتستبعد من قايمة العملاء، وكشوف المديونيات،
// وإجمالي مديونيات العملاء، وسندات القبض/المدفوعات.
// (الفواتير نفسها وحركة الخزنة بتفضل زي ما هي في قاعدة البيانات.)
export const WALK_IN_CLIENT_NAME = "عميل نقدي (بيع سريع)";

export const isWalkInClient = (c) => !!c && (c.name || "").trim().startsWith("عميل نقدي");

export const getWalkInClientIds = (data) =>
  new Set((data.clients || []).filter(isWalkInClient).map((c) => c.id));

// فاتورة مبيعات تخص العميل السريع؟
export const isWalkInInvoice = (inv, walkInIds) =>
  !!inv && inv.type === "sale" && walkInIds.has(inv.client_id);
