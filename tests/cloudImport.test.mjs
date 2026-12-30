import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { createDatabase } from "../src/db/database.js";
import { createAuth } from "../src/db/local/auth.js";
import { initLocalData } from "../src/db/local/data.js";
import { readCloud } from "../src/db/local/cloudImport.js";

let n = 0;
const EMPTY = Object.fromEntries(
  "categories units suppliers stock_levels stock_movements manufacturing_orders payments expenses employees salary_payments attendance advances penalties"
    .split(" ")
    .map((t) => [t, []])
);

const cloudRows = (over = {}) => ({
  ...EMPTY,
  organizations: [{ id: "o1", name: "مصنع قديم" }],
  profiles: [
    { id: "u1", org_id: "o1", full_name: "المالك", email: "Owner@Shop.com", role: "owner", is_active: true },
    {
      id: "u2",
      org_id: "o1",
      full_name: "كاشير",
      email: "cashier@shop.com",
      role: "cashier",
      is_active: true,
    },
    { id: "x9", org_id: "o2", full_name: "غريب", email: "other@x.com", role: "owner", is_active: true },
  ],
  products: [{ id: "p1", org_id: "o1", sku: "A1", name: "قماش" }],
  clients: [{ id: "c1", org_id: "o1", name: "عميل" }],
  invoices: [{ id: "v1", org_id: "o1", invoice_number: "INV-2026-001", type: "sale" }],
  invoice_items: [
    { id: "i1", invoice_id: "v1", product_id: "p1", quantity: 2 },
    { id: "i2", invoice_id: "other", product_id: "p1", quantity: 9 },
  ],
  invoice_returns: [],
  cash_vouchers: [],
  ...over,
});

function fakeClient(tables, { password = "secret1", role } = {}) {
  const query = (table) => {
    let rows = tables[table];
    const q = {
      select: () => q,
      order: () => q,
      eq: (key, value) => {
        rows = rows?.filter((r) => r[key] === value);
        return q;
      },
      range: async (from, to) =>
        rows
          ? { data: rows.slice(from, to + 1), error: null }
          : { data: null, error: new Error(`no ${table}`) },
    };
    return q;
  };
  const profiles = role ? tables.profiles.map((p) => (p.id === "u1" ? { ...p, role } : p)) : tables.profiles;
  return {
    from: (table) => query(table === "profiles" ? "profiles" : table),
    auth: {
      signInWithPassword: async ({ email, password: given }) =>
        email.toLowerCase() === "owner@shop.com" && given === password
          ? { data: { user: { id: "u1" } }, error: null }
          : { data: {}, error: new Error("bad") },
      signOut: async () => ({}),
    },
    _profiles: profiles,
  };
}

async function freshAuth() {
  const db = createDatabase(`cloud_${++n}`);
  await db.open();
  return { db, auth: createAuth(db) };
}

const args = { email: "owner@shop.com", password: "secret1" };

test("imports the old organization and signs the old owner in", async () => {
  const { db, auth } = await freshAuth();
  const found = await readCloud(fakeClient(cloudRows()), args);
  assert.equal(found.counts.members, 2);
  assert.equal(found.counts.invoices, 1);
  await auth.importOrganization({ ...found, password: args.password });
  assert.equal((await db.organizations.get("o1")).name, "مصنع قديم");
  assert.equal(await db.invoice_items.count(), 1);
  const opened = await initLocalData(db, () => ({}));
  assert.equal(opened.products.length, 1);
  assert.equal(opened.invoices[0].items.length, 1);
  assert.ok(auth.pendingRecovery());
  assert.equal((await auth.signInWithPassword(args)).error, null);
  assert.ok((await auth.signInWithPassword({ email: "cashier@shop.com", password: "secret1" })).error);
  await auth.procedures.reset_member_secret({ p_profile_id: "u2", p_password: "newpass1" });
  const cashier = await auth.signInWithPassword({ email: "CASHIER@shop.com", password: "newpass1" });
  assert.equal(cashier.error, null);
});

test("rejects wrong password, non-owner, duplicate usernames and missing tables", async () => {
  await assert.rejects(readCloud(fakeClient(cloudRows()), { ...args, password: "nope" }), /غير صحيحة/);
  const nonOwner = cloudRows();
  nonOwner.profiles[0].role = "admin";
  await assert.rejects(readCloud(fakeClient(nonOwner), args), /المالك/);
  const dup = cloudRows();
  dup.profiles[1].email = "OWNER@shop.com";
  await assert.rejects(readCloud(fakeClient(dup), args), /مكرر/);
  const missing = cloudRows();
  delete missing.cash_vouchers;
  await assert.rejects(readCloud(fakeClient(missing), args));
});

test("usernames stay unique regardless of case", async () => {
  const { auth } = await freshAuth();
  await auth.setupOwner({
    organization: { name: "م" },
    owner: { full_name: "المالك", email: "Boss", password: "1234" },
  });
  await assert.rejects(
    auth.procedures.create_member({ full_name: "x", email: "BOSS", password: "1234", role: "cashier" }),
    /مستخدم بالفعل/
  );
});

test("import is refused when an owner already exists", async () => {
  const { auth } = await freshAuth();
  await auth.setupOwner({
    organization: { name: "م" },
    owner: { full_name: "المالك", email: "boss", password: "1234" },
  });
  const found = await readCloud(fakeClient(cloudRows()), args);
  await assert.rejects(auth.importOrganization({ ...found, password: args.password }), /بالفعل/);
});

test("a short old password still signs in and can be changed afterwards", async () => {
  const { auth } = await freshAuth();
  const found = await readCloud(fakeClient(cloudRows(), { password: "123" }), { ...args, password: "123" });
  await auth.importOrganization({ ...found, password: "123" });
  assert.equal((await auth.signInWithPassword({ ...args, password: "123" })).error, null);
  await assert.rejects(auth.procedures.change_own_secret({ p_current: "123", p_password: "12" }));
  await auth.procedures.change_own_secret({ p_current: "123", p_password: "654321" });
  assert.equal((await auth.signInWithPassword({ ...args, password: "654321" })).error, null);
});

test("the first-run seed never wipes a database that already has accounts", async () => {
  const { db, auth } = await freshAuth();
  const found = await readCloud(fakeClient(cloudRows()), args);
  await auth.importOrganization({ ...found, password: args.password });
  await db.settings.clear();
  assert.equal((await initLocalData(db, () => ({}))).products.length, 1);
});
