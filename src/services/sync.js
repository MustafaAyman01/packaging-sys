import { sb } from "./supabaseClient";
import { generateId } from "../utils/format";

// يجيب أعلى رقم فاتورة مستخدم فعليًا من قاعدة البيانات مباشرة (مش من الذاكرة المحلية)
// عشان يتفادى تعارض الأرقام لو حد ضاف بيانات تجريبية من SQL أو من جهاز تاني
export async function fetchNextInvoiceNumber(orgId, type) {
  const prefix = type === "sale" ? "INV" : "PUR";
  const year = new Date().getFullYear();
  const yearPrefix = `${prefix}-${year}-`;
  try {
    const { data, error } = await sb
      .from("invoices")
      .select("invoice_number")
      .eq("org_id", orgId)
      .eq("type", type)
      .like("invoice_number", `${yearPrefix}%`);
    if (error || !data) return `${yearPrefix}001`;
    let max = 0;
    data.forEach((row) => {
      const n = parseInt((row.invoice_number || "").slice(yearPrefix.length), 10);
      if (!isNaN(n) && n > max) max = n;
    });
    return `${yearPrefix}${String(max + 1).padStart(3, "0")}`;
  } catch {
    return `${yearPrefix}001`;
  }
}

export const SYNC_TABLES = {
  categories: {
    table: "categories",
    fields: ["name"],
  },
  units: {
    table: "units",
    fields: ["name", "abbreviation"],
  },
  products: {
    table: "products",
    fields: [
      "sku",
      "name",
      "category_id",
      "unit_id",
      "cost_price",
      "sale_price",
      "min_stock_level",
      "is_active",
    ],
  },
  clients: {
    table: "clients",
    fields: ["name", "phone", "email", "address", "tax_number", "type", "credit_limit", "is_active"],
  },
  suppliers: {
    table: "suppliers",
    fields: ["name", "phone", "email", "address", "tax_number", "credit_limit", "is_active"],
  },
  stock_levels: {
    table: "stock_levels",
    fields: ["product_id", "quantity"],
  },
  stock_movements: {
    table: "stock_movements",
    fields: ["product_id", "movement_type", "quantity", "unit_cost", "notes", "reference_type", "created_at"],
  },
  manufacturing_orders: {
    table: "manufacturing_orders",
    fields: [
      "order_number",
      "order_date",
      "material_product_id",
      "material_quantity_used",
      "material_unit_cost",
      "material_cost_total",
      "expense_items",
      "expenses_total",
      "total_cost",
      "output_product_id",
      "output_quantity",
      "cost_per_unit",
      "contractor_supplier_id",
      "contractor_invoice_id",
      "costs_externally_recorded",
      "notes",
      "created_at",
    ],
  },
  invoices: {
    table: "invoices",
    fields: [
      "invoice_number",
      "type",
      "client_id",
      "supplier_id",
      "invoice_date",
      "due_date",
      "subtotal",
      "discount_amount",
      "tax_rate",
      "tax_amount",
      "total_amount",
      "paid_amount",
      "status",
      "notes",
      "created_at",
    ],
    hasItems: true,
  },
  payments: {
    table: "payments",
    fields: [
      "invoice_id",
      "amount",
      "payment_date",
      "method",
      "reference_number",
      "notes",
      "party_type",
      "party_id",
    ],
  },
  expenses: {
    table: "expenses",
    fields: ["title", "amount", "expense_date", "category", "method", "notes"],
  },
  employees: {
    table: "employees",
    fields: [
      "name",
      "job_title",
      "department",
      "phone",
      "email",
      "hire_date",
      "salary",
      "is_active",
      "notes",
      "daily_rate",
      "overtime_hourly_rate",
    ],
  },
  salary_payments: {
    table: "salary_payments",
    fields: [
      "employee_id",
      "amount",
      "period_month",
      "payment_date",
      "method",
      "notes",
      "expense_id",
      "advance_deduction",
      "net_amount",
      "advance_deduction_breakdown",
      "base_salary",
      "deduction_amount",
      "overtime_amount",
      "penalties_amount",
    ],
  },
  attendance: {
    table: "attendance",
    fields: ["employee_id", "date", "status", "notes", "deduction_type", "overtime_hours"],
  },
  advances: {
    table: "advances",
    fields: ["employee_id", "amount", "remaining_amount", "advance_date", "reason", "notes", "method"],
  },
  penalties: {
    table: "penalties",
    fields: ["employee_id", "amount", "penalty_date", "reason", "notes"],
  },
  cash_vouchers: {
    table: "cash_vouchers",
    fields: ["type", "amount", "voucher_date", "party_name", "method", "notes"],
  },
};
const SYNC_ORDER = [
  "categories",
  "units",
  "products",
  "clients",
  "suppliers",
  "stock_levels",
  "employees",
  "stock_movements",
  "manufacturing_orders",
  "invoices",
  "payments",
  "expenses",
  "salary_payments",
  "attendance",
  "advances",
  "penalties",
  "cash_vouchers",
];
function pickFields(obj, fields) {
  const out = {};
  fields.forEach((f) => {
    if (obj[f] !== undefined) out[f] = obj[f] === "" && f.endsWith("_id") ? null : obj[f];
  });
  return out;
}
// يجيب كل صفوف الجدول من غير ما يقف عند الحد الافتراضي (1000 صف) اللي بترجعه
// Supabase/PostgREST تلقائيًا لأي سؤال عادي - بيقسم الطلب لدفعات (1000 كل مرة)
// لحد ما يجيب كل البيانات فعليًا
// أعمدة محددة للجداول الكبيرة/كثيرة الحركة بدل select("*") — بتوفّر Egress كبير (مثلاً eta_response JSON في الفواتير،
// وidempotency_key/created_by في الدفعات). كل عمود هنا موجود فعلاً في الـ schema والواجهة بتستخدمه.
const SELECT_COLUMNS = {
  invoices:
    "id,org_id,invoice_number,type,client_id,supplier_id,invoice_date,due_date,subtotal,discount_amount,tax_rate,tax_amount,total_amount,paid_amount,status,notes,created_at,updated_at",
  payments:
    "id,org_id,invoice_id,amount,payment_date,method,reference_number,notes,created_at,party_type,party_id",
  stock_movements:
    "id,org_id,product_id,movement_type,quantity,unit_cost,notes,reference_type,reference_id,created_at",
  invoice_returns: "id,org_id,invoice_id,reason,total_amount,created_at",
};
const ITEM_COLUMNS = "id,invoice_id,product_id,quantity,unit_price,discount_percent,total_price,returned_quantity";
const colsFor = (table) => SELECT_COLUMNS[table] || "*";

async function fetchAllRows(table, orgId) {
  const pageSize = 1000;
  let from = 0;
  let all = [];
  while (true) {
    const { data: rows, error } = await sb
      .from(table)
      .select(colsFor(table))
      .eq("org_id", orgId)
      .order("id") // ترتيب ثابت: من غيره الـ pagination ممكن يكرر/يفوّت صفوف بين الصفحات
      .range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    all = all.concat(rows || []);
    if (!rows || rows.length < pageSize) break;
    from += pageSize;
  }
  return { data: all, error: null };
}

const mapItem = (it) => ({
  id: it.id,
  product_id: it.product_id,
  quantity: it.quantity,
  unit_price: it.unit_price,
  discount_percent: it.discount_percent,
  total_price: it.total_price,
  returned_quantity: it.returned_quantity || 0,
});
function attachItems(invoices, items) {
  const itemsByInvoice = new Map();
  (items || []).forEach((it) => {
    if (!itemsByInvoice.has(it.invoice_id)) itemsByInvoice.set(it.invoice_id, []);
    itemsByInvoice.get(it.invoice_id).push(mapItem(it));
  });
  // بنربط البنود بفواتير منشأتنا المحمّلة بس (عزل إضافي فوق RLS)
  return invoices.map((inv) => ({ ...inv, items: itemsByInvoice.get(inv.id) || [] }));
}
async function fetchAllInvoiceItems() {
  // ملحوظة: تعمّدنا عدم استخدام .in("invoice_id", invIds) هنا لأنه مع وجود آلاف الفواتير الرابط بيبقى
  // طويل جدًا ويفشل بصمت؛ بنعتمد على RLS لـ invoice_items + pagination بترتيب ثابت.
  let items = [];
  let from = 0;
  const pageSize = 1000;
  while (true) {
    const { data: pageRows, error } = await sb
      .from("invoice_items")
      .select(ITEM_COLUMNS)
      .order("id")
      .range(from, from + pageSize - 1);
    if (error) {
      console.error("fetchCloudData error on invoice_items", error);
      break;
    }
    items = items.concat(pageRows || []);
    if (!pageRows || pageRows.length < pageSize) break;
    from += pageSize;
  }
  return items;
}

// جلب أرصدة المخزون بس (بدل إعادة تحميل كل بيانات المنشأة) — بنستخدمه بعد تعديلات المخزون الذرّية.
export async function fetchStockLevels(orgId) {
  const { data, error } = await fetchAllRows("stock_levels", orgId);
  if (error) throw error;
  return data || [];
}

export async function fetchCloudData(orgId) {
  const result = {};
  const keys = Object.keys(SYNC_TABLES);
  // كل الطلبات بالتوازي (الجداول + المرتجعات + بنود الفواتير) بدل ما بنود الفواتير تستنى باقي الجداول
  const [responses, returnsRes, allItems] = await Promise.all([
    Promise.all(keys.map((key) => fetchAllRows(SYNC_TABLES[key].table, orgId))),
    fetchAllRows("invoice_returns", orgId),
    fetchAllInvoiceItems(),
  ]);
  keys.forEach((key, i) => {
    const { data: rows, error } = responses[i];
    if (error) {
      console.error("fetchCloudData error on", SYNC_TABLES[key].table, error);
      result[key] = [];
      return;
    }
    // عزل إضافي: لا نقبل أي صف org_id بتاعه مختلف عن المنشأة حتى لو RLS اتعطّل أو اتظبط غلط
    result[key] = (rows || []).filter((r) => r.org_id === undefined || r.org_id === orgId);
  });
  // مرتجعات الفواتير — قراءة فقط (بتتكتب من RPC record_invoice_return بس)
  if (returnsRes.error) console.error("fetchCloudData error on invoice_returns", returnsRes.error);
  result.invoice_returns = (returnsRes.data || []).filter((r) => r.org_id === orgId);
  if (result.invoices && result.invoices.length) {
    result.invoices = attachItems(result.invoices, allItems);
  }
  return result;
}

// ── تحديث تدريجي (Incremental) بعد العمليات اللي بتتم عبر RPC ──────────────────────────────
// بدل إعادة تحميل كل الجداول بعد كل بيع/مرتجع/دفعة (وده كان بيسحب الفواتير والبنود والدفعات كلها كل مرة)،
// بنجيب بس الصفوف اللي اتأثرت:
//   invoiceIds       → الفواتير دي + بنودها + دفعاتها
//   stockProductIds  → أرصدة المخزون للأصناف دي بس
//   since + sinceTables → صفوف الجداول "اللي بتتضاف بس" (دفعات/حركات مخزون/سندات/مرتجعات) من وقت معيّن
//   replaceTables    → جداول صغيرة بتتجاب كاملة (لو لازم)
// الناتج: { merge: {key: rows}, replace: {key: rows} } والـ App بيدمجها بالـ id في الـ state.
const SINCE_TABLES = {
  payments: { table: "payments", key: "payments" },
  stock_movements: { table: "stock_movements", key: "stock_movements" },
  cash_vouchers: { table: "cash_vouchers", key: "cash_vouchers" },
  invoice_returns: { table: "invoice_returns", key: "invoice_returns" },
  expenses: { table: "expenses", key: "expenses" },
};
export async function fetchIncremental(orgId, spec = {}) {
  const merge = {};
  const replace = {};
  const jobs = [];
  const { invoiceIds = [], stockProductIds = [], since, sinceTables = [], replaceTables = [] } = spec;
  const ids = [...new Set((invoiceIds || []).filter(Boolean))];
  if (ids.length) {
    jobs.push(
      (async () => {
        const [inv, items, pays] = await Promise.all([
          sb.from("invoices").select(colsFor("invoices")).eq("org_id", orgId).in("id", ids),
          sb.from("invoice_items").select(ITEM_COLUMNS).in("invoice_id", ids),
          sb.from("payments").select(colsFor("payments")).eq("org_id", orgId).in("invoice_id", ids),
        ]);
        if (inv.error) throw inv.error;
        if (items.error) throw items.error;
        merge.invoices = attachItems(inv.data || [], items.data || []);
        if (!pays.error) merge.payments = [...(merge.payments || []), ...(pays.data || [])];
      })()
    );
  }
  const pids = [...new Set((stockProductIds || []).filter(Boolean))];
  if (pids.length) {
    jobs.push(
      (async () => {
        const { data, error } = await sb
          .from("stock_levels")
          .select("*")
          .eq("org_id", orgId)
          .in("product_id", pids);
        if (error) throw error;
        merge.stock_levels = data || [];
      })()
    );
  }
  if (since) {
    sinceTables.forEach((name) => {
      const cfg = SINCE_TABLES[name];
      if (!cfg) return;
      jobs.push(
        (async () => {
          const { data, error } = await sb
            .from(cfg.table)
            .select(colsFor(cfg.table))
            .eq("org_id", orgId)
            .gte("created_at", since);
          if (error) throw error;
          merge[cfg.key] = [...(merge[cfg.key] || []), ...(data || [])];
        })()
      );
    });
  }
  replaceTables.forEach((key) => {
    const cfg = SYNC_TABLES[key];
    if (!cfg) return;
    jobs.push(
      (async () => {
        const { data, error } = await fetchAllRows(cfg.table, orgId);
        if (error) throw error;
        replace[key] = data || [];
      })()
    );
  });
  await Promise.all(jobs);
  // عزل إضافي: نتجاهل أي صف من منشأة تانية
  Object.keys(merge).forEach((k) => {
    merge[k] = merge[k].filter((r) => r.org_id === undefined || r.org_id === orgId);
  });
  return { merge, replace };
}
// يدمج صفوف جديدة في قائمة موجودة بالـ id (تحديث لو موجود، إضافة لو جديد)
export function mergeRowsById(existing, incoming) {
  if (!incoming || !incoming.length) return existing;
  const map = new Map((existing || []).map((r) => [r.id, r]));
  incoming.forEach((r) => map.set(r.id, { ...(map.get(r.id) || {}), ...r }));
  return Array.from(map.values());
}
export async function pushInitialData(orgId, localData) {
  const idMap = {};
  const mapId = (oldId) => {
    if (!oldId) return null;
    if (!idMap[oldId]) idMap[oldId] = generateId();
    return idMap[oldId];
  };
  for (const key of SYNC_ORDER) {
    const cfg = SYNC_TABLES[key];
    const items = localData[key] || [];
    if (!items.length) continue;
    if (key === "invoices") {
      const invRows = items.map((inv) => {
        const row = pickFields(inv, cfg.fields);
        row.id = mapId(inv.id);
        row.org_id = orgId;
        if (row.client_id) row.client_id = mapId(row.client_id);
        if (row.supplier_id) row.supplier_id = mapId(row.supplier_id);
        return row;
      });
      const { error } = await sb.from(cfg.table).insert(invRows);
      if (error) console.error("pushInitialData invoices error", error);
      const itemRows = [];
      items.forEach((inv) =>
        (inv.items || []).forEach((it) => {
          itemRows.push({
            id: generateId(),
            invoice_id: idMap[inv.id],
            product_id: mapId(it.product_id),
            quantity: it.quantity,
            unit_price: it.unit_price,
            discount_percent: it.discount_percent || 0,
            total_price: it.total_price,
          });
        })
      );
      if (itemRows.length) {
        const { error: ie } = await sb.from("invoice_items").insert(itemRows);
        if (ie) console.error("pushInitialData invoice_items error", ie);
      }
      continue;
    }
    const rows = items.map((item) => {
      const row = pickFields(item, cfg.fields);
      row.id = mapId(item.id);
      row.org_id = orgId;
      [
        "product_id",
        "client_id",
        "supplier_id",
        "category_id",
        "unit_id",
        "employee_id",
        "invoice_id",
        "expense_id",
        "material_product_id",
        "output_product_id",
      ].forEach((fk) => {
        if (row[fk]) row[fk] = mapId(row[fk]);
      });
      return row;
    });
    const { error } = await sb.from(cfg.table).insert(rows);
    if (error) console.error("pushInitialData error on", cfg.table, error);
  }
}
// وصف بديل مفهوم لليوزر لأنواع الجداول اللي مفيهاش اسم/عنوان واضح على مستوى
// السجل نفسه (زي حركات المخزون أو أرصدة المخزون)، بدل ما نضطر نعرض الـ ID
// الداخلي للسجل وهو شكل مش مفهوم للمستخدم العادي.
function fallbackLabelByTable(item, tableName) {
  switch (tableName) {
    case "stock_movements": {
      const typeLabels = {
        in: "إضافة مخزون",
        out: "صرف مخزون",
        adjustment: "تسوية مخزون",
      };
      const type = typeLabels[item?.movement_type] || "حركة مخزون";
      return item?.quantity != null ? `${type} (الكمية: ${item.quantity})` : type;
    }
    case "stock_levels":
      return "تحديث رصيد المخزون";
    case "manufacturing_orders":
      return "أمر تصنيع";
    default:
      return null;
  }
}
function itemLabel(item, tableName) {
  return (
    item?.name ||
    item?.title ||
    item?.invoice_number ||
    item?.order_number ||
    item?.party_name ||
    item?.full_name ||
    (item?.amount != null ? `دفعة بمبلغ ${item.amount}` : null) ||
    fallbackLabelByTable(item, tableName) ||
    "سجل بيانات"
  );
}
// تسجيل في سجل الأنشطة لعمليات بتتم عن طريق RPC مباشرة (مش عن طريق syncTableChange)،
// عشان نحافظ على نفس الأثر التدقيقي اللي كان موجود قبل التحويل لـ RPC.
// rows: [{ action, table_name, record_id, details }]
// إدراج صفوف السجل مع محاولة إعادة واحدة عند فشل مؤقت (شبكة/ضغط) حتى لا تضيع الأحداث.
// user_id يُفرض من قاعدة البيانات (trigger) = auth.uid() ولا يُعتمد على قيمة العميل.
async function insertActivityRows(rows) {
  if (!sb || !rows?.length) return;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { error } = await sb.from("activity_log").insert(rows);
      if (!error) return;
      console.error("activity_log insert error", error);
      if (error.code === "42501" || error.code === "23514") return; // رفض صلاحيات/قيد: إعادة المحاولة لن تفيد
    } catch (e) {
      console.error("activity_log insert exception", e);
    }
    await new Promise((r) => setTimeout(r, 800));
  }
}
export function logActivityRows(orgId, userId, rows) {
  if (!sb || !orgId || !rows?.length) return;
  insertActivityRows(rows.map((r) => ({ org_id: orgId, user_id: userId || null, ...r })));
}
export async function syncTableChange(orgId, key, oldItems, newItems, userId) {
  const cfg = SYNC_TABLES[key];
  if (!cfg) return [];
  const errors = [];
  const oldMap = new Map(oldItems.map((i) => [i.id, i]));
  const newMap = new Map(newItems.map((i) => [i.id, i]));
  const toUpsert = [];
  const logRows = [];
  newMap.forEach((item, id) => {
    const old = oldMap.get(id);
    if (!old || JSON.stringify(old) !== JSON.stringify(item)) {
      const row = pickFields(item, cfg.fields);
      row.id = id;
      row.org_id = orgId;
      toUpsert.push(row);
      logRows.push({
        org_id: orgId,
        user_id: userId || null,
        action: old ? "update" : "create",
        table_name: cfg.table,
        record_id: id,
        details: {
          label: itemLabel(item, cfg.table),
          old: old ? pickFields(old, cfg.fields) : null,
          new: row,
        },
      });
    }
  });
  const toDelete = [];
  oldMap.forEach((item, id) => {
    if (!newMap.has(id)) {
      toDelete.push(id);
      logRows.push({
        org_id: orgId,
        user_id: userId || null,
        action: "delete",
        table_name: cfg.table,
        record_id: id,
        details: {
          label: itemLabel(item, cfg.table),
          old: pickFields(item, cfg.fields),
        },
      });
    }
  });
  const failedIds = new Set();
  if (toUpsert.length) {
    const { error } = await sb.from(cfg.table).upsert(toUpsert);
    if (error) {
      console.error("syncTableChange upsert error on", cfg.table, error, toUpsert);
      errors.push({
        table: cfg.table,
        op: "upsert",
        message: error.message,
      });
      // مهم: لو فشل حفظ الصف الأساسي، لازم نستبعده من أي معالجة تالية (زي بنود
      // الفاتورة) عشان منحاولش نربط بيانات بصف مش موجود فعليًا في قاعدة البيانات
      toUpsert.forEach((r) => failedIds.add(r.id));
    }
  }
  if (toDelete.length) {
    const { error } = await sb.from(cfg.table).delete().in("id", toDelete);
    if (error) {
      console.error("syncTableChange delete error on", cfg.table, error);
      errors.push({
        table: cfg.table,
        op: "delete",
        message: error.message,
      });
    }
  }
  // نسجّل فقط العمليات اللي نجحت فعلًا (بدل إسقاط السجل كله لو عملية واحدة فشلت)
  const okLogRows = logRows.filter((r) => {
    if (r.action === "delete") return !errors.some((e) => e.op === "delete");
    return !failedIds.has(r.record_id);
  });
  if (okLogRows.length) insertActivityRows(okLogRows);
  if (cfg.hasItems) {
    for (const [id, item] of newMap) {
      if (failedIds.has(id)) continue; // الفاتورة نفسها فشلت، منحاولش نسجل بنودها
      const old = oldMap.get(id);
      const oldItemsArr = old?.items || [];
      const newItemsArr = item.items || [];
      if (JSON.stringify(oldItemsArr) === JSON.stringify(newItemsArr)) continue;
      const rows = newItemsArr.map((it) => ({
        id: it.id && it.id.length === 36 ? it.id : generateId(),
        invoice_id: id,
        product_id: it.product_id,
        quantity: it.quantity,
        unit_price: it.unit_price,
        discount_percent: it.discount_percent || 0,
        total_price: it.total_price,
      }));
      const newIds = new Set(rows.map((r) => r.id));
      // نحذف بس البنود القديمة اللي فعلاً اتشالت من الفاتورة (مش موجودة في القائمة
      // الجديدة)، وسايبين الباقي عشان الـ upsert التالي يحدّثه بدل حذفه وإعادة إضافته
      const idsToDelete = oldItemsArr.map((it) => it.id).filter((oid) => oid && !newIds.has(oid));
      if (idsToDelete.length) {
        const { error: delErr } = await sb.from("invoice_items").delete().in("id", idsToDelete);
        if (delErr) console.error("syncTableChange invoice_items delete error", delErr);
      }
      if (rows.length) {
        // upsert بدل insert: لو الـ id موجود بالفعل (تعديل فاتورة) يتحدّث بدل ما يدّي
        // duplicate key error زي ما كان بيحصل مع delete+insert المنفصلين
        const { error } = await sb.from("invoice_items").upsert(rows);
        if (error) {
          console.error("syncTableChange invoice_items error", error);
          errors.push({
            table: "invoice_items",
            op: "upsert",
            message: error.message,
          });
        }
      }
    }
    for (const id of toDelete) {
      await sb.from("invoice_items").delete().eq("invoice_id", id);
    }
  }
  return errors;
}
