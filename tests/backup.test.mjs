import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { createDatabase } from "../src/db/database.js";
import { createAuth } from "../src/db/local/auth.js";
import { createBackup, readBackup, restoreBackup, wipeDatabase } from "../src/db/local/backup.js";
import { initLocalData } from "../src/db/local/data.js";

let n = 0;
async function setup() {
  const db = createDatabase(`backup_${++n}`);
  await db.open();
  const auth = createAuth(db);
  await auth.setupOwner({
    organization: { name: "مصنع" },
    owner: { full_name: "المالك", email: "owner", password: "1234" },
  });
  return { db, auth };
}

test("backup restores every table after a wipe", async () => {
  const { db, auth } = await setup();
  await db.clients.add({ id: "c1", name: "عميل" });
  await db.invoice_items.add({ id: "i1", invoice_id: "v1" });
  const text = await createBackup(db);
  await wipeDatabase(db);
  assert.equal(await auth.hasOwner(), false);
  await restoreBackup(db, text);
  assert.equal((await db.clients.get("c1")).name, "عميل");
  assert.equal(await db.invoice_items.count(), 1);
  const login = await auth.signInWithPassword({ email: "owner", password: "1234" });
  assert.equal(login.error, null);
});

test("damaged or foreign files are rejected and data stays", async () => {
  const { db } = await setup();
  const good = JSON.parse(await createBackup(db));
  const edited = structuredClone(good);
  edited.data.profiles[0].full_name = "x";
  await assert.rejects(restoreBackup(db, JSON.stringify(edited)), /checksum/);
  await assert.rejects(readBackup(db, "{"));
  await assert.rejects(readBackup(db, JSON.stringify({ ...good, format: "other" })));
  assert.equal(await db.profiles.count(), 1);
});

test("recovery code resets the owner secret once", async () => {
  const { auth } = await setup();
  const code = auth.pendingRecovery();
  auth.acknowledgeRecovery();
  const args = { email: "owner", password: "5678" };
  await assert.rejects(auth.recoverOwner({ ...args, code: "WRONG" }));
  await auth.recoverOwner({ ...args, code: code.toLowerCase() });
  assert.notEqual(auth.pendingRecovery(), code);
  await assert.rejects(auth.recoverOwner({ ...args, code }));
  assert.equal((await auth.signInWithPassword(args)).error, null);
});

test("changing the secret keeps the recovery code", async () => {
  const { auth } = await setup();
  const code = auth.pendingRecovery();
  await auth.procedures.change_own_secret({ p_current: "1234", p_password: "9999" });
  await auth.recoverOwner({ email: "owner", code, password: "5678" });
});

test("first run starts empty", async () => {
  const db = createDatabase(`backup_${++n}`);
  const data = await initLocalData(db, () => ({}));
  assert.ok(Object.values(data).every((rows) => rows.length === 0));
});
