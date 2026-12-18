import { useState } from "react";
import { db } from "../../db";
import { wipeDatabase } from "../../db/local/backup";
import { STORAGE_KEY } from "../../constants/emptyDataTemplate";
import { sb } from "../../services/supabaseClient";
import { saveBackup } from "./files";
import { RestoreButton } from "./RestoreButton";

const CONFIRM_WORD = "مسح";

export function BackupPanel({ isOwner, toast }) {
  const [word, setWord] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const fail = (message) => toast(`⚠️ ${message}`);

  const backup = async () => {
    try {
      if (await saveBackup()) toast("تم حفظ النسخة الاحتياطية ✓");
    } catch (error) {
      fail(error.message);
    }
  };

  const safetyCopy = async (prefix) => {
    const result = await saveBackup(prefix);
    if (!result) return false;
    return result.verified || confirm("اتأكد إن ملف النسخة الاحتياطية اتحفظ فعلًا في التنزيلات. هل تكمل؟");
  };

  const reset = async () => {
    setBusy(true);
    try {
      const { error } = await sb.rpc("verify_owner_secret", { p_password: password });
      if (error) throw error;
      if (await safetyCopy("unifra-before-reset")) {
        await wipeDatabase(db);
        localStorage.removeItem(STORAGE_KEY);
        sessionStorage.clear();
        location.reload();
        return;
      }
    } catch (error) {
      fail(error.message);
    }
    setBusy(false);
  };

  return (
    <>
      <div className="card">
        <div className="card-header">
          <span className="card-title">النسخ الاحتياطي والاستعادة</span>
        </div>
        <div className="card-body">
          <p>
            النسخة تشمل كل البيانات وحسابات المستخدمين. احفظها على فلاشة في مكان آمن، ولا تشاركها مع أي شخص.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-primary" onClick={backup}>
              حفظ نسخة احتياطية
            </button>
            {isOwner && (
              <RestoreButton onError={fail} beforeRestore={() => safetyCopy("unifra-before-restore")} />
            )}
          </div>
        </div>
      </div>
      {isOwner && (
        <div className="card" style={{ marginTop: 20 }}>
          <div className="card-header">
            <span className="card-title">مسح البيانات وإعادة التهيئة</span>
          </div>
          <div className="card-body">
            <p>يمسح كل البيانات والحسابات من هذا الجهاز بعد حفظ نسخة احتياطية تلقائيًا.</p>
            <div className="form-row form-row-2">
              <div className="form-group">
                <label htmlFor="reset-word">اكتب كلمة «{CONFIRM_WORD}» للتأكيد</label>
                <input id="reset-word" value={word} onChange={(e) => setWord(e.target.value)} />
              </div>
              <div className="form-group">
                <label htmlFor="reset-password">كلمة مرور المالك</label>
                <input
                  id="reset-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            </div>
            <button
              className="btn btn-danger"
              disabled={busy || word.trim() !== CONFIRM_WORD || !password}
              onClick={reset}
            >
              مسح وإعادة التهيئة
            </button>
          </div>
        </div>
      )}
    </>
  );
}
