// مستويات الصلاحية لكل شاشة: none (غير مسموح) / view (مشاهدة فقط) / edit (تعديل)
//
// شكل profiles.allowed_pages (jsonb):
//   - null                       → صلاحيات الدور الافتراضية (edit للشاشات المسموحة للدور)
//   - ["pos","invoices"]         → الشكل القديم: الشاشات المذكورة = edit، الباقي none
//   - {"pos":"edit","reports":"view"} → الشكل الجديد: أي شاشة غير مذكورة = none
export const ACCESS_NONE = "none";
export const ACCESS_VIEW = "view";
export const ACCESS_EDIT = "edit";

// شاشات للعرض فقط بطبيعتها (مفيش فيها كتابة)، فمستوى "تعديل" ملوش معنى عليها
export const VIEW_ONLY_PAGES = ["dashboard", "reports", "activity_log"];

export const ACCESS_LABELS = {
  [ACCESS_NONE]: "🚫 غير مسموح",
  [ACCESS_VIEW]: "👁️ مشاهدة فقط",
  [ACCESS_EDIT]: "✏️ تعديل",
};

// تحويل allowed_pages بأي شكل (قديم/جديد) لخريطة { pageId: level }
export function permsToMap(allowed) {
  if (Array.isArray(allowed)) {
    return Object.fromEntries(allowed.map((id) => [id, ACCESS_EDIT]));
  }
  if (allowed && typeof allowed === "object") return { ...allowed };
  return null;
}

// مستوى وصول المستخدم لشاشة معينة
export function getPageAccess(profile, navItem, myRole) {
  if (myRole === "owner") return ACCESS_EDIT; // المالك مبيتقفلش عليه أبداً
  const map = permsToMap(profile?.allowed_pages);
  if (map) {
    const level = map[navItem.id];
    return level === ACCESS_VIEW || level === ACCESS_EDIT ? level : ACCESS_NONE;
  }
  return navItem.roles.includes(myRole) ? ACCESS_EDIT : ACCESS_NONE;
}

// ── تعطيل أزرار الكتابة في وضع المشاهدة ────────────────────────────────────
// أزرار مسموحة دايماً حتى في المشاهدة (إغلاق/رجوع/طباعة/تصدير/بحث...)
const SAFE_EXACT = /^(×|✕|إلغاء|إغلاق|رجوع|cancel|close|back)$/i;
const SAFE_CONTAINS = /طباعة|🖨|تصدير|export|print|بحث|search|عرض|view|تحديث|refresh|التالي|السابق/i;
// نص بيدل على عملية كتابة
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
