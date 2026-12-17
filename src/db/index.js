import { createDatabase } from "./database.js";
import { createRepository } from "./repository.js";

export const db = createDatabase();
export const localStore = createRepository(db);

export async function openLocalDb() {
  await db.open();
  await navigator.storage?.persist?.();
}
