import { useEffect, useState } from "react";
import { db } from "../../db";
import { wipeDatabase } from "../../db/local/backup";
import { STORAGE_KEY } from "../../constants/emptyDataTemplate";
import { sb } from "../../services/supabaseClient";
import { deriveBackupKey } from "../../db/local/backupCrypto";
import { chooseFolder, runAutoBackup } from "./autoBackup";
import { APP_VERSION } from "../../constants/version";
import { saveBackup } from "./files";
import { prefs } from "./prefs";
import { RestoreButton } from "./RestoreButton";

const CONFIRM_WORD = "مسح";

export function BackupPanel({ isOwner, toast }) {
  const [word, setWord] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const fail = (message) => toast(`⚠️ ${message}`);
  const [folder, setFolder] = useState(null);
  const [encrypted, setEncrypted] = useState(false);
  const [persisted, setPersisted] = useState(null);
  const [phrase, setPhrase] = useState("");
  const [phrase2, setPhrase2] = useState("");

  const load = async () => {
    setFolder((await prefs.get("folder"))?.name ?? null);
    setEncrypted(!!(await prefs.get("crypt")));
    setPersisted((await navigator.storage?.persisted?.()) ?? null);
  };
  useEffect(() => {
    load();
  }, []);

  const guard = (work) => async () => {
    try {
      await work();
    } catch (error) {
      if (error.name !== "AbortError") fail(error.message);
    }
    load();
  };

  const pickFolder = guard(async () => {
    await chooseFolder(prefs);
    const state = await runAutoBackup({ db, prefs, interactive: true, force: true });
    toast(state === "done" ? "تم تفعيل النسخ التلقائي وحفظ أول نسخة ✓" : "تعذّر الكتابة في الفولدر");
  });
  const stopAuto = guard(() => prefs.del("folder"));
  const keepStorage = guard(async () => {
    if (!(await navigator.storage?.persist?.())) fail("المتصفح رفض التخزين الدائم");
  });
  const encrypt = guard(async () => {
    if (phrase.length < 8) throw new Error("كلمة سر النسخة لازم تكون 8 أحرف على الأقل");
    if (phrase !== phrase2) throw new Error("تأكيد كلمة السر غير مطابق");
    await prefs.set("crypt", await deriveBackupKey(phrase));
    setPhrase("");
    setPhrase2("");
    toast("تم تفعيل تشفير النسخ — احفظ كلمة السر، من غيرها مش هتقدر تستعيد ✓");
  });
  const decrypt = guard(() => prefs.del("crypt"));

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
      <p style={{ fontSize: 12, opacity: 0.6 }}>إصدار {APP_VERSION}</p>
      <div className="card" style={{ marginTop: 20 }}>
        <div className="card-header">
          <span className="card-title">نسخ تلقائي يومي</span>
        </div>
        <div className="card-body">
          {folder ? (
            <p>مفعّل في فولدر «{folder}» (آخر 14 نسخة). يعمل أثناء استخدام التطبيق وعند قفل اليوم.</p>
          ) : (
            <p>
              اختار فولدر (يفضّل داخل Google Drive أو OneDrive أو فلاشة) وهيتحفظ فيه نسخة كل يوم تلقائيًا.
            </p>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-primary" onClick={pickFolder}>
              {folder ? "تغيير الفولدر" : "اختيار فولدر"}
            </button>
            {folder && (
              <button className="btn btn-secondary" onClick={stopAuto}>
                إيقاف
              </button>
            )}
          </div>
          {!window.showDirectoryPicker && <p>المتصفح ده لا يدعم الفولدر التلقائي — استخدم Chrome أو Edge.</p>}
        </div>
      </div>
      <div className="card" style={{ marginTop: 20 }}>
        <div className="card-header">
          <span className="card-title">تشفير النسخ الاحتياطية</span>
        </div>
        <div className="card-body">
          {encrypted ? (
            <>
              <p>التشفير مفعّل. لو ضاعت كلمة السر مفيش طريقة لفتح النسخ المشفرة.</p>
              <button className="btn btn-secondary" onClick={decrypt}>
                إيقاف التشفير
              </button>
            </>
          ) : (
            <div className="form-row form-row-2">
              <div className="form-group">
                <label htmlFor="enc-phrase">كلمة سر النسخ</label>
                <input
                  id="enc-phrase"
                  type="password"
                  value={phrase}
                  onChange={(e) => setPhrase(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label htmlFor="enc-phrase2">تأكيد كلمة السر</label>
                <input
                  id="enc-phrase2"
                  type="password"
                  value={phrase2}
                  onChange={(e) => setPhrase2(e.target.value)}
                />
              </div>
              <button className="btn btn-primary" onClick={encrypt} disabled={!phrase}>
                تفعيل التشفير
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="card" style={{ marginTop: 20 }}>
        <div className="card-header">
          <span className="card-title">حماية التخزين</span>
        </div>
        <div className="card-body">
          <p>
            التخزين الدائم: {persisted ? "مفعّل ✓" : "غير مفعّل — المتصفح ممكن يمسح البيانات لو المساحة قلّت"}
          </p>
          {!persisted && (
            <button className="btn btn-secondary" onClick={keepStorage}>
              طلب التخزين الدائم
            </button>
          )}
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
