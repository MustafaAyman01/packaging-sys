import { useEffect, useRef } from "react";
import { isWriteButton } from "../utils/permissions";

// يلفّ الشاشة في وضع "مشاهدة فقط": يعرض شريط تنبيه، ويعطّل أزرار الإضافة/التعديل/الحذف/الحفظ
// (حتى اللي بتظهر لاحقاً جوه النوافذ المنبثقة) عن طريق MutationObserver.
export function ReadOnlyGuard({ active, children }) {
  const ref = useRef(null);

  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return undefined;
    const apply = () => {
      root.querySelectorAll("button").forEach((btn) => {
        if (btn.dataset.roBlocked === "1" || !isWriteButton(btn)) return;
        btn.dataset.roBlocked = "1";
        btn.disabled = true;
        btn.title = "وضع المشاهدة فقط";
        btn.style.opacity = "0.4";
        btn.style.cursor = "not-allowed";
      });
      root.querySelectorAll("[data-ro-write]").forEach((el) => {
        if (el.dataset.roBlocked === "1") return;
        el.dataset.roBlocked = "1";
        el.disabled = true;
        el.title = "وضع المشاهدة فقط";
        el.style.opacity = "0.5";
        el.style.cursor = "not-allowed";
      });
    };
    apply();
    const obs = new MutationObserver(apply);
    obs.observe(root, { childList: true, subtree: true });
    return () => obs.disconnect();
  }, [active]);

  if (!active) return children;
  return (
    <div
      ref={ref}
      onSubmitCapture={(e) => {
        if (!e.target?.closest?.("[data-ro-allow]")) e.preventDefault();
      }}
    >
      <div
        className="alert"
        style={{ background: "var(--surface3)", color: "var(--text2)", marginBottom: 16 }}
      >
        👁️ وضع المشاهدة فقط — تقدر تشوف البيانات وتبحث، لكن مش مسموح لك بالإضافة أو التعديل أو الحذف في الشاشة
        دي.
      </div>
      {children}
    </div>
  );
}
