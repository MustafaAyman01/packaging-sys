const OPTIONAL_UNIQUE = {
  products: "sku",
  profiles: "email",
  payments: "idempotency_key",
};

export const SNAPSHOT_TABLES = [
  "categories",
  "units",
  "products",
  "clients",
  "suppliers",
  "stock_levels",
  "stock_movements",
  "manufacturing_orders",
  "invoices",
  "invoice_returns",
  "payments",
  "expenses",
  "employees",
  "salary_payments",
  "attendance",
  "cash_vouchers",
  "advances",
  "penalties",
  "cash_sessions",
  "held_sales",
  "activity_log",
];

function clean(table, row) {
  const field = OPTIONAL_UNIQUE[table];
  if (!field || (row[field] !== "" && row[field] !== null)) return row;
  const copy = { ...row };
  delete copy[field];
  return copy;
}

const itemRows = (invoice) =>
  (invoice.items || []).map((item, index) => ({
    ...item,
    id: item.id || `${invoice.id}:${index}`,
    invoice_id: invoice.id,
    line_no: index,
  }));

const withoutItems = ({ items, ...invoice }) => invoice;

function toItem({ invoice_id, line_no, ...item }) {
  return item;
}

export function createRepository(db) {
  const atomic = (tables, work) => db.transaction("rw", tables, work);

  const get = (table, id) => db.table(table).get(id);
  const list = (table) => db.table(table).toArray();
  const put = (table, row) => db.table(table).put(clean(table, row));
  const remove = (table, id) => db.table(table).delete(id);
  const findBy = (table, index, value) => db.table(table).where(index).equals(value).toArray();
  const search = (table, index, prefix, limit = 50) =>
    db.table(table).where(index).startsWithIgnoreCase(prefix).limit(limit).toArray();

  const saveInvoice = (invoice) =>
    atomic(["invoices", "invoice_items"], async () => {
      await db.invoices.put(withoutItems(invoice));
      await db.invoice_items.where("invoice_id").equals(invoice.id).delete();
      await db.invoice_items.bulkAdd(itemRows(invoice));
    });

  const getInvoice = (id) =>
    db.transaction("r", ["invoices", "invoice_items"], async () => {
      const invoice = await db.invoices.get(id);
      if (!invoice) return undefined;
      const items = await db.invoice_items.where("invoice_id").equals(id).sortBy("line_no");
      return { ...invoice, items: items.map(toItem) };
    });

  const deleteInvoice = (id) =>
    atomic(["invoices", "invoice_items"], async () => {
      await db.invoice_items.where("invoice_id").equals(id).delete();
      await db.invoices.delete(id);
    });

  const importSnapshot = (data) =>
    atomic([...SNAPSHOT_TABLES, "invoice_items"], async () => {
      await db.invoice_items.clear();
      for (const table of SNAPSHOT_TABLES) {
        const rows = data[table] || [];
        await db.table(table).clear();
        if (table === "invoices") {
          await db.invoices.bulkAdd(rows.map(withoutItems));
          await db.invoice_items.bulkAdd(rows.flatMap(itemRows));
        } else {
          await db.table(table).bulkAdd(rows.map((row) => clean(table, row)));
        }
      }
    });

  const exportSnapshot = () =>
    db.transaction("r", [...SNAPSHOT_TABLES, "invoice_items"], async () => {
      const data = {};
      for (const table of SNAPSHOT_TABLES) data[table] = await db.table(table).toArray();
      const byInvoice = new Map();
      for (const item of await db.invoice_items.orderBy("invoice_id").toArray()) {
        if (!byInvoice.has(item.invoice_id)) byInvoice.set(item.invoice_id, []);
        byInvoice.get(item.invoice_id).push(item);
      }
      data.invoices = data.invoices.map((invoice) => ({
        ...invoice,
        items: (byInvoice.get(invoice.id) || []).sort((a, b) => a.line_no - b.line_no).map(toItem),
      }));
      data.products = data.products.map((product) => ({ sku: "", ...product }));
      return data;
    });

  return {
    atomic,
    get,
    list,
    put,
    remove,
    findBy,
    search,
    saveInvoice,
    getInvoice,
    deleteInvoice,
    importSnapshot,
    exportSnapshot,
  };
}
