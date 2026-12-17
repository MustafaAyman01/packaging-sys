export const ACCESS_NONE = "none";
export const ACCESS_VIEW = "view";
export const ACCESS_EDIT = "edit";

export const VIEW_ONLY_PAGES = ["dashboard", "reports", "activity_log"];

const SALES = ["owner", "admin", "accountant", "cashier", "sales"];
const BOOKS = ["owner", "admin", "accountant"];
const MANAGERS = ["owner", "admin"];

export const PAGE_ROLES = {
  dashboard: MANAGERS,
  pos: SALES,
  invoices: SALES,
  clients: SALES,
  products: [...SALES, "warehouse"],
  stock: ["owner", "admin", "warehouse"],
  manufacturing_orders: ["owner", "admin", "warehouse"],
  suppliers: [...BOOKS, "warehouse"],
  payments: BOOKS,
  cash_vouchers: BOOKS,
  cash_register: BOOKS,
  expenses: BOOKS,
  hr: BOOKS,
  csv_import: MANAGERS,
  reports: BOOKS,
  activity_log: MANAGERS,
  settings: [...SALES, "warehouse", "staff"],
};

export const ACCESS_LABELS = {
  [ACCESS_NONE]: "🚫 غير مسموح",
  [ACCESS_VIEW]: "👁️ مشاهدة فقط",
  [ACCESS_EDIT]: "✏️ تعديل",
};

export function permsToMap(allowed) {
  if (Array.isArray(allowed)) {
    return Object.fromEntries(allowed.map((id) => [id, ACCESS_EDIT]));
  }
  if (allowed && typeof allowed === "object") return { ...allowed };
  return null;
}

export function getPageAccess(profile, navItem, myRole) {
  if (myRole === "owner") return ACCESS_EDIT;
  const map = permsToMap(profile?.allowed_pages);
  if (map) {
    const level = map[navItem.id];
    return level === ACCESS_VIEW || level === ACCESS_EDIT ? level : ACCESS_NONE;
  }
  return navItem.roles.includes(myRole) ? ACCESS_EDIT : ACCESS_NONE;
}

const SAFE_EXACT = /^(×|✕|إلغاء|إغلاق|رجوع|cancel|close|back)$/i;
const SAFE_CONTAINS = /طباعة|🖨|تصدير|export|print|بحث|search|عرض|view|تحديث|refresh|التالي|السابق/i;
const WRITE_EXACT = /^(حاضر|غائب|إجازة|متأخر)$/;
const WRITE_CONTAINS =
  /حذف|مسح|تعديل|إضافة|حفظ|اعتماد|تأكيد|تسجيل|إلغاء الفاتورة|دفع|سداد|تحصيل|استيراد|تطبيق|ترحيل|إنشاء|جديد|تعليق|مرتجع|فتح الخزنة|قفل الخزنة|صفّر الحساب|✏️|🗑|delete|remove|edit|add|save|confirm|approve|pay|import|apply|create|new/i;

export function isWriteButton(btn) {
  if (btn.closest("[data-ro-allow]")) return false;
  if (btn.classList.contains("close-btn")) return false;
  const text = (btn.textContent || "").trim();
  if (SAFE_EXACT.test(text)) return false;
  if (SAFE_CONTAINS.test(text)) return false;
  if (/(^|\s)(btn-primary|btn-danger|btn-success)(\s|$)/.test(btn.className)) return true;
  return text.startsWith("+") || WRITE_EXACT.test(text) || WRITE_CONTAINS.test(text);
}
