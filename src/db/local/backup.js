import { fail } from "./shared.js";

export const BACKUP_FORMAT = "unifra-backup";
export const BACKUP_VERSION = 1;
const LAST_BACKUP = "last_backup";

async function sha256(text) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createBackup(db) {
  const data = await db.transaction("r", db.tables, async () => {
    const out = {};
    for (const table of db.tables) out[table.name] = await table.toArray();
    out.settings = out.settings.filter((row) => row.key !== LAST_BACKUP);
    return out;
  });
  const payload = JSON.stringify(data);
  return JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    created_at: new Date().toISOString(),
    checksum: await sha256(payload),
    data,
  });
}

export async function readBackup(db, text) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    fail("الملف تالف أو ليس ملف نسخة احتياطية");
  }
  if (file?.format !== BACKUP_FORMAT || !file.data || typeof file.data !== "object") {
    fail("الملف ليس نسخة احتياطية من هذا النظام");
  }
  if (file.version !== BACKUP_VERSION) fail("إصدار ملف النسخة غير مدعوم");
  if (file.checksum !== (await sha256(JSON.stringify(file.data)))) {
    fail("فشل التحقق من سلامة الملف (checksum) — الملف تالف أو تم تعديله");
  }
  const names = db.tables.map((t) => t.name);
  const complete =
    Object.keys(file.data).every((name) => names.includes(name)) &&
    db.tables.every((table) => {
      const rows = file.data[table.name];
      const key = table.schema.primKey.keyPath;
      return Array.isArray(rows) && rows.every((row) => row && typeof row[key] === "string");
    });
  if (!complete) fail("بنية ملف النسخة غير مكتملة أو غير صحيحة");
  const accounts = new Set(file.data.credentials.map((c) => c.user_id));
  if (!file.data.profiles.some((p) => p.role === "owner" && p.is_active && accounts.has(p.id))) {
    fail("النسخة لا تحتوي على حساب مالك صالح");
  }
  return file;
}

export async function restoreBackup(db, text) {
  const { data } = await readBackup(db, text);
  await db.transaction("rw", db.tables, async () => {
    for (const table of db.tables) {
      await table.clear();
      await table.bulkAdd(data[table.name]);
    }
  });
}

export const wipeDatabase = (db) =>
  db.transaction("rw", db.tables, async () => {
    for (const table of db.tables) await table.clear();
    await db.settings.put({ key: "initialized" });
  });

export const markBackup = (db) => db.settings.put({ key: LAST_BACKUP, at: new Date().toISOString() });
export const lastBackupAt = async (db) => (await db.settings.get(LAST_BACKUP))?.at ?? null;
