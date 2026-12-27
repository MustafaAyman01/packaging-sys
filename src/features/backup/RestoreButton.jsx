import { useRef } from "react";
import { db } from "../../db";
import { isEncryptedBackup, readBackup, restoreBackup } from "../../db/local/backup";

export function RestoreButton({ onError, beforeRestore, className = "btn btn-secondary" }) {
  const input = useRef(null);

  const pick = async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const passphrase = isEncryptedBackup(text) ? prompt("كلمة سر النسخة الاحتياطية:") : undefined;
      if (passphrase === null) return;
      const { created_at } = await readBackup(db, text, passphrase);
      const when = new Date(created_at).toLocaleString("ar-EG");
      if (!confirm(`النسخة سليمة وتاريخها ${when}.\nهيتم استبدال كل البيانات الحالية بها. متابعة؟`)) return;
      if (beforeRestore && !(await beforeRestore())) return;
      await restoreBackup(db, text, passphrase);
      sessionStorage.clear();
      location.reload();
    } catch (error) {
      onError(error.message);
    }
  };

  return (
    <>
      <button type="button" className={className} onClick={() => input.current.click()}>
        استعادة من ملف
      </button>
      <input ref={input} type="file" accept=".json,application/json" hidden onChange={pick} />
    </>
  );
}
