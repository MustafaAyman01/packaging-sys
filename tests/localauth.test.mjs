import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { createDatabase } from "../src/db/database.js";
import { createAuth } from "../src/db/local/auth.js";
import { createLocalBackend } from "../src/db/local/backend.js";

let n = 0;
async function setup() {
  const db = createDatabase(`auth_${++n}`);
  await db.open();
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  const auth = createAuth(db, storage);
  const sb = createLocalBackend(db, { auth });
  const owner = await auth.setupOwner({
    organization: { name: "مصنع" },
    owner: { full_name: "المالك", email: "Owner", password: "1234" },
  });
  const login = (email, password = "1234") => auth.signInWithPassword({ email, password });
  const add = async (email, role) => {
    const { data, error } = await sb.rpc("create_member", {
      full_name: email,
      email,
      password: "1234",
      role,
    });
    if (error) throw error;
    return data;
  };
  return { db, auth, sb, owner, login, add };
}

test("stores only a salted hash and allows a single first-run setup", async () => {
  const { db, auth, owner, login } = await setup();
  const credential = await db.credentials.get(owner.id);
  assert.ok(credential.salt && credential.hash);
  assert.ok(!JSON.stringify(credential).includes('"1234"'));
  await assert.rejects(
    auth.setupOwner({
      organization: { name: "x" },
      owner: { full_name: "y", email: "zzz", password: "1234" },
    })
  );
  await auth.signOut();
  assert.ok((await login("owner", "0000")).error);
  assert.equal((await login("OWNER")).error, null);
});

test("only an owner can create or promote an owner", async () => {
  const { sb, owner, login, add } = await setup();
  await add("admin1", "admin");
  const cashier = await add("cash1", "cashier");
  await login("admin1");
  await assert.rejects(add("boss", "owner"));
  assert.ok((await sb.rpc("update_member_role", { p_profile_id: cashier.id, p_role: "owner" })).error);
  assert.ok((await sb.rpc("deactivate_member", { p_profile_id: owner.id })).error);
  assert.ok((await sb.rpc("reset_member_secret", { p_profile_id: owner.id, p_password: "9999" })).error);
  await login("cash1");
  await assert.rejects(add("other", "cashier"));
  await login("owner");
  assert.equal((await add("boss", "owner")).role, "owner");
});

test("blocks direct writes, hidden credentials and unauthorised procedures", async () => {
  const { sb, login, add } = await setup();
  await add("store1", "warehouse");
  await login("store1");
  assert.ok((await sb.from("profiles").insert({ role: "owner" })).error);
  assert.ok((await sb.from("credentials").select("*")).error);
  assert.ok((await sb.rpc("open_cash_session", { p_opening_balance: 0 })).error);
});

test("locks after repeated failures and rejects deactivated users", async () => {
  const { sb, login, add } = await setup();
  const cashier = await add("cash1", "cashier");
  await sb.rpc("deactivate_member", { p_profile_id: cashier.id });
  assert.ok((await login("cash1")).error);
  for (let i = 0; i < 5; i++) await login("owner", "0000");
  assert.ok((await login("owner")).error);
});
