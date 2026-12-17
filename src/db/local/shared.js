export const newId = () => crypto.randomUUID();
export const now = () => new Date().toISOString();
export const localDay = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
export const num = (v) => Math.round((+v || 0) * 1e6) / 1e6;
export const fail = (message) => {
  throw new Error(message);
};
export const isWalkInName = (name) => String(name || "").startsWith("عميل نقدي");
export const MONEY_TABLES = ["payments", "cash_vouchers", "expenses", "advances"];
export const METHODS = ["cash", "instapay", "vodafone_cash", "bank_transfer", "card", "check", "other"];

export const normalizeMethod = (method) => {
  const value = String(method || "cash")
    .trim()
    .toLowerCase();
  if (!METHODS.includes(value)) fail(`طريقة دفع غير مدعومة: ${method}`);
  return value;
};

let actorId = null;
export const setActor = (id) => {
  actorId = id;
};
export const getActor = () => actorId;

export const logActivity = (db, action, table_name, record_id, label, extra = {}) =>
  db.activity_log.add({
    id: newId(),
    user_id: actorId,
    action,
    table_name,
    record_id,
    details: { label, ...extra },
    created_at: now(),
  });

export const getOpenSession = (db) => db.cash_sessions.where("open_key").equals("open").first();

export async function stampMoneyRow(db, row) {
  const session = await getOpenSession(db);
  return { ...row, created_at: now(), cash_session_id: session?.id ?? null };
}

export async function assertUnlocked(db, row) {
  const sessions = await db.cash_sessions.toArray();
  const locked = row.cash_session_id
    ? sessions.some((s) => s.id === row.cash_session_id && s.status === "closed")
    : (row.method || "cash") === "cash" &&
      sessions.some(
        (s) => s.status === "closed" && s.closed_at > row.created_at && row.created_at >= s.opened_at
      );
  if (locked)
    fail("لا يمكن تعديل أو حذف حركة تابعة لوردية مقفولة — سجّل قيدًا عكسيًا (سند/مصروف) بدلًا من ذلك");
}

export async function moveStock(db, productId, delta, movement) {
  if (!productId || !num(delta)) return 0;
  const level = await db.stock_levels.where("product_id").equals(productId).first();
  const before = num(level?.quantity);
  const after = Math.max(0, num(before + delta));
  await db.stock_levels.put({ ...(level || { id: newId(), product_id: productId }), quantity: after });
  if (movement) {
    await db.stock_movements.add({
      id: newId(),
      product_id: productId,
      quantity: Math.abs(num(delta)),
      movement_type: delta > 0 ? "in" : "out",
      created_at: now(),
      ...movement,
    });
  }
  return num(after - before);
}
