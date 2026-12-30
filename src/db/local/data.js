import { createRepository } from "../repository.js";
import { assertUnlocked, logActivity, MONEY_TABLES, moveStock, newId, stampMoneyRow } from "./shared.js";

const LOCKED_FIELDS = ["amount", "method", "type", "voucher_date", "expense_date", "advance_date"];

const labelOf = (row) =>
  row.name || row.title || row.invoice_number || row.order_number || row.party_name || "سجل بيانات";

function uniquify(rows, field) {
  const seen = new Set();
  return (rows || []).map((row) => {
    if (!row[field]) return row;
    let value = row[field];
    for (let n = 2; seen.has(value); n++) value = `${row[field]}-${n}`;
    seen.add(value);
    return value === row[field] ? row : { ...row, [field]: value };
  });
}

export function normalizeSnapshot(data) {
  const levels = new Map((data.stock_levels || []).map((l) => [l.product_id, l]));
  const attendance = new Map((data.attendance || []).map((a) => [`${a.employee_id}|${a.date}`, a]));
  return {
    ...data,
    products: uniquify(data.products, "sku"),
    invoices: uniquify(data.invoices, "invoice_number"),
    stock_levels: [...levels.values()].map((l) => ({ id: newId(), ...l })),
    attendance: [...attendance.values()],
  };
}

export async function initLocalData(db, loadLegacy) {
  const repository = createRepository(db);
  await db.transaction("rw", db.tables, async () => {
    if ((await db.settings.get("initialized")) || (await db.profiles.count()) > 0) return;
    await repository.importSnapshot(normalizeSnapshot(loadLegacy()));
    await db.settings.put({ key: "initialized" });
  });
  return repository.exportSnapshot();
}

export const applyChanges = (db, table, oldItems, newItems) =>
  db.transaction("rw", db.tables, async () => {
    const repository = createRepository(db);
    const before = new Map(oldItems.map((row) => [row.id, row]));
    const after = new Set(newItems.map((row) => row.id));
    const money = MONEY_TABLES.includes(table);
    const logged = !["stock_movements", "stock_levels", "activity_log"].includes(table);

    for (const [id, old] of before) {
      if (after.has(id)) continue;
      if (money) {
        const stored = await db.table(table).get(id);
        if (stored) await assertUnlocked(db, stored);
      }
      if (table === "invoices") await repository.deleteInvoice(id);
      else await repository.remove(table, id);
      if (logged) await logActivity(db, "delete", table, id, labelOf(old));
    }

    for (const row of newItems) {
      const old = before.get(row.id);
      if (old && JSON.stringify(old) === JSON.stringify(row)) continue;
      let next = row;
      if (money) {
        next = { ...row, amount: +row.amount };
        const stored = old && (await db.table(table).get(row.id));
        if (!stored) next = await stampMoneyRow(db, next);
        else {
          if (LOCKED_FIELDS.some((f) => stored[f] !== next[f])) await assertUnlocked(db, stored);
          next = { ...next, created_at: stored.created_at, cash_session_id: stored.cash_session_id };
        }
      }
      if (table === "invoices") await repository.saveInvoice(next);
      else await repository.put(table, next);
      if (logged) await logActivity(db, old ? "update" : "create", table, row.id, labelOf(row));
    }
  });

export const adjustStock = (db, productId, delta) =>
  db.transaction("rw", db.tables, () => moveStock(db, productId, delta));
