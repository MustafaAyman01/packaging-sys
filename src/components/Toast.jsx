import { useEffect } from "react";

// نبرة الرسالة بتتحدد من بادئتها/كلماتها (عرض فقط) عشان نلوّنها ونوضّح نوعها — الرسالة نفسها ما بتتغيّرش.
function toastTone(msg) {
  if (typeof msg !== "string") return "info";
  const m = msg.trim();
  if (/^(⚠️|⚠|❌|⛔|🚫)/.test(m) || /(^|\s)(خطأ|تعذر|تعذّر|فشل|مرفوض|غير مسموح|مش مسموح)/.test(m))
    return "error";
  if (/^(✓|✅)/.test(m) || /(✓|✅)\s*$/.test(m) || /^تم\s/.test(m)) return "success";
  return "info";
}

const TONE_ICON = { success: "✓", error: "!", info: "i" };

export function Toast({ msg, onHide }) {
  const tone = toastTone(msg);
  useEffect(() => {
    // رسائل الخطأ بتفضل وقت أطول شوية عشان تتقرأ
    const t = setTimeout(onHide, tone === "error" ? 4500 : 2500);
    return () => clearTimeout(t);
  }, []);
  return (
    <div
      className={`toast toast-${tone}`}
      role={tone === "error" ? "alert" : "status"}
      aria-live={tone === "error" ? "assertive" : "polite"}
    >
      <span className="toast-icon" aria-hidden="true">
        {TONE_ICON[tone]}
      </span>
      <span className="toast-text">{msg}</span>
    </div>
  );
}
