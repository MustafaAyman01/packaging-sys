import { db } from "../../db";
import { prefs } from "./prefs";
import { createBackup, markBackup } from "../../db/local/backup";

export const BACKUP_EVENT = "unifra:backup";

const stamp = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16)
    .replace(/[T:]/g, "-");
};

export async function saveBackup(prefix = "unifra-backup") {
  const name = `${prefix}-${stamp()}.json`;
  let handle = null;
  if (window.showSaveFilePicker) {
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: "Backup", accept: { "application/json": [".json"] } }],
      });
    } catch (error) {
      if (error.name === "AbortError") return null;
    }
  }
  const content = await createBackup(db, await prefs.get("crypt"));
  if (handle) {
    const writer = await handle.createWritable();
    await writer.write(content);
    await writer.close();
  } else {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([content], { type: "application/json" }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
  await markBackup(db);
  window.dispatchEvent(new Event(BACKUP_EVENT));
  return { verified: !!handle };
}
