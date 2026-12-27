import { useEffect, useState } from "react";
import { db } from "../../db";
import { lastBackupAt } from "../../db/local/backup";
import { runAutoBackup } from "./autoBackup";
import { BACKUP_EVENT, saveBackup } from "./files";
import { prefs } from "./prefs";

const REMIND_AFTER_DAYS = 7;

export function OfflineStatus({ canBackup, toast }) {
  const [ready, setReady] = useState(false);
  const [last, setLast] = useState(null);
  const [needsAccess, setNeedsAccess] = useState(false);

  useEffect(() => {
    let active = true;
    navigator.serviceWorker?.ready.then(() => active && setReady(true));
    const load = () => lastBackupAt(db).then((at) => active && setLast(at));
    load();
    navigator.storage?.persist?.();
    const auto = (interactive = false) =>
      canBackup &&
      runAutoBackup({ db, prefs, interactive })
        .then((state) => active && setNeedsAccess(state === "needs-permission"))
        .catch(() => {});
    auto();
    const timer = setInterval(auto, 3600000);
    const onHide = () => document.visibilityState === "hidden" && auto();
    document.addEventListener("visibilitychange", onHide);
    const onAuto = () => auto(true);
    const onClosed = () =>
      runAutoBackup({ db, prefs, force: true })
        .then((s) => s !== "done" && toast("افتكر تاخد نسخة احتياطية قبل ما تقفل الجهاز"))
        .catch(() => {});
    window.addEventListener("unifra:auto", onAuto);
    window.addEventListener("unifra:day-closed", onClosed);
    window.addEventListener(BACKUP_EVENT, load);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("unifra:auto", onAuto);
      window.removeEventListener("unifra:day-closed", onClosed);
      active = false;
      window.removeEventListener(BACKUP_EVENT, load);
    };
  }, [canBackup]);

  const days = last ? Math.floor((Date.now() - new Date(last)) / 86400000) : null;
  const due = days === null || days >= REMIND_AFTER_DAYS;
  const label = !last
    ? "لم تُحفظ نسخة احتياطية بعد"
    : `آخر نسخة: ${new Date(last).toLocaleDateString("ar-EG", { day: "numeric", month: "short" })}`;

  const backup = () =>
    saveBackup().then(
      (saved) => saved && toast("تم حفظ النسخة الاحتياطية ✓"),
      (error) => toast(`⚠️ ${error.message}`)
    );

  return (
    <>
      <span className="save-badge" role="status">
        {ready ? "● جاهز للعمل أوفلاين" : "○ لم يكتمل تجهيز الأوفلاين"}
      </span>
      {needsAccess && (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          style={{ borderColor: "var(--amber)", color: "var(--amber)" }}
          onClick={() => window.dispatchEvent(new Event("unifra:auto"))}
        >
          تفعيل النسخ التلقائي
        </button>
      )}
      {canBackup && (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          style={due ? { borderColor: "var(--amber)", color: "var(--amber)" } : undefined}
          title="حفظ نسخة احتياطية الآن"
          onClick={backup}
        >
          {label}
        </button>
      )}
    </>
  );
}
