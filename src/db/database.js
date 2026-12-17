import Dexie from "dexie";
import { AUTH_STORES, DB_NAME, STORES } from "./schema.js";

export function createDatabase(name = DB_NAME) {
  const db = new Dexie(name);
  db.version(1).stores(STORES);
  db.version(2).stores(AUTH_STORES);

  db.cash_sessions.hook("creating", (_key, row) => {
    if (row.status === "open") row.open_key = "open";
    else delete row.open_key;
  });
  db.cash_sessions.hook("updating", (changes, _key, row) => {
    const status = changes.status ?? row.status;
    return { open_key: status === "open" ? "open" : undefined };
  });

  return db;
}
