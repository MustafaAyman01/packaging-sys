import { createBackup, markBackup } from "../../db/local/backup.js";

export const AUTO_KEEP = 14;
const DAY = 86400000;
const NAME = /^unifra-auto-.*\.json$/;
const EVENT = "unifra:backup";

const stamp = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16)
    .replace(/[T:]/g, "-");
};

export async function chooseFolder(prefs) {
  const handle = await window.showDirectoryPicker({ id: "unifra-backup", mode: "readwrite" });
  await prefs.set("folder", handle);
  await prefs.del("auto_at");
  return handle.name;
}

export async function runAutoBackup({ db, prefs, interactive = false, force = false }) {
  const folder = await prefs.get("folder");
  if (!folder) return "off";
  const last = (await prefs.get("auto_at")) || 0;
  if (!force && Date.now() - last < DAY) return "fresh";

  const options = { mode: "readwrite" };
  let permission = await folder.queryPermission(options);
  if (permission !== "granted" && interactive) permission = await folder.requestPermission(options);
  if (permission !== "granted") return "needs-permission";

  const content = await createBackup(db, await prefs.get("crypt"));
  const file = await folder.getFileHandle(`unifra-auto-${stamp()}.json`, { create: true });
  const writer = await file.createWritable();
  await writer.write(content);
  await writer.close();
  if ((await file.getFile()).size !== new Blob([content]).size) return "failed";

  const names = [];
  for await (const name of folder.keys()) if (NAME.test(name)) names.push(name);
  for (const name of names.sort().reverse().slice(AUTO_KEEP)) await folder.removeEntry(name);

  await prefs.set("auto_at", Date.now());
  await markBackup(db);
  globalThis.dispatchEvent?.(new Event(EVENT));
  return "done";
}
