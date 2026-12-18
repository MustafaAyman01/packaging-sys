import { useEffect, useState } from "react";
import { db } from "../../db";
import { lastBackupAt } from "../../db/local/backup";
import { BACKUP_EVENT, saveBackup } from "./files";

const REMIND_AFTER_DAYS = 7;

export function OfflineStatus({ canBackup, toast }) {
  const [ready, setReady] = useState(false);
  const [last, setLast] = useState(null);

  useEffect(() => {
    let active = true;
    navigator.serviceWorker?.ready.then(() => active && setReady(true));
    const load = () => lastBackupAt(db).then((at) => active && setLast(at));
    load();
    window.addEventListener(BACKUP_EVENT, load);
    return () => {
      active = false;
      window.removeEventListener(BACKUP_EVENT, load);
    };
  }, []);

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
