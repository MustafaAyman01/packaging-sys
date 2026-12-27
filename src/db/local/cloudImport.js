import { permsToMap } from "../../utils/permissions.js";
import { fail } from "./shared.js";

const REQUIRED = [
  "categories",
  "units",
  "products",
  "clients",
  "suppliers",
  "stock_levels",
  "stock_movements",
  "manufacturing_orders",
  "invoices",
  "payments",
  "expenses",
  "employees",
  "salary_payments",
  "attendance",
  "advances",
  "penalties",
  "cash_vouchers",
  "invoice_returns",
];
const OPTIONAL = ["cash_sessions"];
const PAGE = 1000;

const normalizeLogin = (value) =>
  String(value || "")
    .trim()
    .toLowerCase();

async function pageAll(build) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE) return rows;
  }
}

export async function connectCloud(url, anonKey) {
  if (!String(url || "").trim() || !String(anonKey || "").trim()) fail("رابط Supabase والمفتاح مطلوبين");
  const { createClient } = await import("@supabase/supabase-js");
  return createClient(url.trim(), anonKey.trim(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function readCloud(client, { email, password }) {
  const login = await client.auth.signInWithPassword({ email: String(email || "").trim(), password });
  const uid = login.data?.user?.id || login.data?.session?.user?.id;
  if (login.error || !uid) fail("بيانات الدخول القديمة غير صحيحة");

  try {
    const own = (await pageAll(() => client.from("profiles").select("*").eq("id", uid).order("id")))[0];
    if (!own?.is_active) fail("الحساب القديم غير مفعّل");
    if (own.role !== "owner") fail("الاستيراد متاح بحساب المالك فقط");
    const orgId = own.org_id;
    const org = (
      await pageAll(() => client.from("organizations").select("*").eq("id", orgId).order("id"))
    )[0];
    if (!org) fail("تعذّر قراءة بيانات المنشأة");

    const byOrg = (table) => pageAll(() => client.from(table).select("*").eq("org_id", orgId).order("id"));
    const snapshot = {};
    for (const table of REQUIRED) snapshot[table] = await byOrg(table);
    for (const table of OPTIONAL) snapshot[table] = await byOrg(table).catch(() => []);

    const invoiceIds = new Set(snapshot.invoices.map((i) => i.id));
    const items = await pageAll(() => client.from("invoice_items").select("*").order("id"));
    const grouped = new Map();
    for (const item of items) {
      if (!invoiceIds.has(item.invoice_id)) continue;
      if (!grouped.has(item.invoice_id)) grouped.set(item.invoice_id, []);
      grouped.get(item.invoice_id).push(item);
    }
    snapshot.invoices = snapshot.invoices.map((i) => ({ ...i, items: grouped.get(i.id) || [] }));

    const members = (await byOrg("profiles")).map((m) => ({
      id: m.id,
      org_id: orgId,
      full_name: String(m.full_name || m.email || "").trim(),
      email: normalizeLogin(m.email),
      role: m.role,
      is_active: m.is_active !== false,
      allowed_pages: permsToMap(m.allowed_pages),
      created_at: m.created_at || new Date().toISOString(),
    }));
    const seen = new Set();
    for (const member of members) {
      if (member.email.length < 3) fail("يوجد مستخدم قديم باسم دخول غير صالح");
      if (seen.has(member.email)) fail(`اسم المستخدم مكرر في البيانات القديمة: ${member.email}`);
      seen.add(member.email);
    }

    const flags = (await byOrg("feature_flags").catch(() => [])).filter((f) => f.id && f.feature_key);
    return {
      ownerId: uid,
      organization: { ...org, name: org.name, name_ar: org.name_ar || org.name },
      members,
      snapshot,
      flags,
      counts: {
        products: snapshot.products.length,
        clients: snapshot.clients.length,
        suppliers: snapshot.suppliers.length,
        invoices: snapshot.invoices.length,
        members: members.length,
      },
    };
  } finally {
    await client.auth.signOut().catch(() => {});
  }
}
