import { computeReturn, remainingQtys } from "../../utils/returns.js";
import {
  fail,
  getOpenSession,
  isWalkInName,
  localDay,
  logActivity,
  moveStock,
  newId,
  now,
  num,
  stampMoneyRow,
} from "./shared.js";
import { recordPayment } from "./money.js";

export async function loadInvoice(db, id) {
  const invoice = await db.invoices.get(id);
  if (!invoice) return undefined;
  const items = await db.invoice_items.where("invoice_id").equals(id).sortBy("line_no");
  return { ...invoice, items };
}

const statusFor = (total, paid, current) => {
  if (paid >= total - 0.01) return "paid";
  if (paid > 0) return "partial";
  return current === "confirmed" || current === "draft" ? current : "draft";
};

function buildItems(invoiceId, items, previous = []) {
  if (!items?.length) fail("الفاتورة لازم تحتوي على بند واحد على الأقل");
  const known = new Map(previous.map((i) => [i.id, i]));
  const used = new Set();
  return items.map((item, index) => {
    const old = known.get(item.id);
    const quantity = num(item.quantity);
    const unit_price = +item.unit_price;
    const discount_percent = +item.discount_percent || 0;
    if (!item.product_id && !(old && !old.product_id)) fail("كل بند لازم يحتوي على منتج");
    if (!(quantity > 0)) fail("كمية البند لازم تكون أكبر من صفر");
    if (!(unit_price >= 0)) fail("سعر البند لا يمكن أن يكون سالبًا");
    if (discount_percent < 0 || discount_percent > 100) fail("خصم البند لازم يكون بين 0 و100");
    let id = item.id && !used.has(item.id) ? item.id : newId();
    if (!old && item.id && previous.length) id = newId();
    used.add(id);
    return {
      id,
      invoice_id: invoiceId,
      line_no: index,
      product_id: item.product_id || null,
      quantity,
      unit_price,
      discount_percent,
      total_price: num(quantity * unit_price * (1 - discount_percent / 100)),
      returned_quantity: 0,
    };
  });
}

function totalsFor(items, discount, taxRate) {
  const subtotal = num(items.reduce((s, i) => s + i.total_price, 0));
  const discount_amount = +discount || 0;
  if (discount_amount < 0 || discount_amount > subtotal + 0.001) fail("الخصم لازم يكون بين 0 وإجمالي البنود");
  const tax_rate = +taxRate || 0;
  const tax_amount = num((subtotal - discount_amount) * (tax_rate / 100));
  return {
    subtotal,
    discount_amount,
    tax_rate,
    tax_amount,
    total_amount: num(subtotal - discount_amount + tax_amount),
  };
}

async function requireRefs(db, type, args, items) {
  const party =
    type === "sale"
      ? args.p_client_id && (await db.clients.get(args.p_client_id))
      : args.p_supplier_id && (await db.suppliers.get(args.p_supplier_id));
  if (!party) fail(type === "sale" ? "العميل مطلوب" : "المورد مطلوب");
  for (const item of items) {
    if (item.product_id && !(await db.products.get(item.product_id))) fail("منتج غير موجود");
  }
  return party;
}

async function syncCostPrices(db, invoice, items) {
  if (invoice.type !== "purchase") return;
  for (const item of items) {
    if (!item.product_id) continue;
    const lines = await db.invoice_items.where("product_id").equals(item.product_id).toArray();
    const others = await db.invoices.bulkGet(lines.map((l) => l.invoice_id));
    const newer = others.some(
      (o) =>
        o &&
        o.id !== invoice.id &&
        o.type === "purchase" &&
        o.status !== "cancelled" &&
        (o.invoice_date || "") > (invoice.invoice_date || "")
    );
    if (!newer) await db.products.update(item.product_id, { cost_price: item.unit_price });
  }
}

async function nextNumber(db, type) {
  const prefix = `${type === "sale" ? "INV" : "PUR"}-${new Date().getFullYear()}-`;
  const rows = await db.invoices.where("invoice_number").startsWith(prefix).toArray();
  const max = rows.reduce((m, r) => Math.max(m, parseInt(r.invoice_number.slice(prefix.length), 10) || 0), 0);
  return prefix + String(max + 1).padStart(3, "0");
}

const byProduct = (items) =>
  items.reduce((map, i) => {
    if (i.product_id) map.set(i.product_id, num((map.get(i.product_id) || 0) + i.quantity));
    return map;
  }, new Map());

export async function createInvoice(db, args) {
  if (!args.p_invoice_id) fail("p_invoice_id is required");
  if (!["sale", "purchase"].includes(args.p_type)) fail("نوع فاتورة غير صحيح");
  const existing = await loadInvoice(db, args.p_invoice_id);
  if (existing) return { status: "already_applied", invoice: existing };

  const type = args.p_type;
  const items = buildItems(args.p_invoice_id, args.p_items);
  if (items.some((i) => !i.product_id)) fail("كل بند لازم يحتوي على منتج");
  const party = await requireRefs(db, type, args, items);
  const totals = totalsFor(items, args.p_discount_amount, args.p_tax_rate);
  let paid = +args.p_payment?.amount || 0;
  if (Math.abs(paid - totals.total_amount) <= 0.01) paid = totals.total_amount;
  if (type === "sale" && isWalkInName(party.name) && paid < totals.total_amount - 0.01)
    fail("البيع على «عميل نقدي» لازم يتسدد بالكامل — اختر عميلًا مسجّلًا للبيع الآجل أو الجزئي");

  const invoice = {
    id: args.p_invoice_id,
    invoice_number: await nextNumber(db, type),
    type,
    client_id: type === "sale" ? args.p_client_id : null,
    supplier_id: type === "purchase" ? args.p_supplier_id : null,
    invoice_date: args.p_invoice_date || localDay(),
    due_date: args.p_due_date || null,
    ...totals,
    paid_amount: 0,
    status: args.p_initial_status === "confirmed" ? "confirmed" : "draft",
    notes: args.p_notes || "",
    created_at: now(),
    updated_at: now(),
  };
  await db.invoices.add(invoice);
  await db.invoice_items.bulkAdd(items);
  for (const item of items) {
    await moveStock(db, item.product_id, type === "sale" ? -item.quantity : item.quantity, {
      reference_type: "invoice",
      reference_id: invoice.id,
      unit_cost: item.unit_price,
    });
  }
  await syncCostPrices(db, invoice, items);
  if (paid > 0) {
    await recordPayment(db, {
      p_idempotency_key: `${invoice.id}:payment`,
      p_amount: paid,
      p_payment_date: invoice.invoice_date,
      p_method: args.p_payment.method,
      p_reference_number: args.p_payment.reference_number || "",
      p_notes: args.p_payment.notes || "",
      p_allocations: [{ invoice_id: invoice.id, amount: paid }],
    });
  }
  await logActivity(db, "create", "invoices", invoice.id, invoice.invoice_number);
  return { status: "created", invoice: await loadInvoice(db, invoice.id) };
}

const COLLECT_METHODS = ["cash", "vodafone_cash", "instapay", "bank_transfer", "check", "other"];

export async function updateInvoice(db, args) {
  const current = await loadInvoice(db, args.p_invoice_id);
  if (!current) fail("الفاتورة غير موجودة");
  if (current.status === "cancelled") fail("لا يمكن تعديل فاتورة ملغاة");
  if (args.p_expected_updated_at && current.updated_at !== args.p_expected_updated_at)
    fail("الفاتورة اتعدلت من مكان تاني — حدّث الصفحة وحاول تاني");
  const returns = await db.invoice_returns.where("invoice_id").equals(current.id).count();
  if (returns || current.items.some((i) => i.returned_quantity > 0)) fail("لا يمكن تعديل فاتورة عليها مرتجع");

  const items = buildItems(current.id, args.p_items, current.items);
  const party = await requireRefs(db, current.type, args, items);
  const totals = totalsFor(items, args.p_discount_amount, args.p_tax_rate);
  const paid = +current.paid_amount || 0;
  if (totals.total_amount < paid - 0.01)
    fail("الإجمالي الجديد أقل من المدفوع — عدّل أو احذف الدفعات من شاشة المدفوعات أولًا");
  let newPaid = Math.min(paid, totals.total_amount);
  const method = String(args.p_collect_method || "cash").toLowerCase();
  let collect = 0;
  if (num(args.p_collect_amount) > 0.009) {
    if (!COLLECT_METHODS.includes(method)) fail(`طريقة دفع غير مدعومة: ${args.p_collect_method}`);
    collect = num(Math.min(args.p_collect_amount, Math.max(totals.total_amount - newPaid, 0)));
    newPaid = num(newPaid + collect);
  }
  if (
    current.type === "sale" &&
    isWalkInName(party.name) &&
    totals.total_amount > newPaid + 0.01 &&
    (totals.total_amount > current.total_amount + 0.01 || args.p_client_id !== current.client_id)
  )
    fail("البيع على «عميل نقدي» لازم يتسدد بالكامل — اختر عميلًا مسجّلًا للبيع الآجل أو الجزئي");

  const before = byProduct(current.items);
  const after = byProduct(items);
  for (const productId of new Set([...before.keys(), ...after.keys()])) {
    const change = num((after.get(productId) || 0) - (before.get(productId) || 0));
    await moveStock(db, productId, current.type === "sale" ? -change : change, {
      reference_type: "invoice",
      reference_id: current.id,
      notes: `تعديل فاتورة ${current.invoice_number}`,
    });
  }

  const { items: _, ...header } = current;
  const invoice = {
    ...header,
    client_id: current.type === "sale" ? args.p_client_id : null,
    supplier_id: current.type === "purchase" ? args.p_supplier_id : null,
    invoice_date: args.p_invoice_date || current.invoice_date,
    due_date: args.p_due_date || null,
    ...totals,
    paid_amount: newPaid,
    status: statusFor(totals.total_amount, newPaid, current.status),
    notes: args.p_notes || "",
    updated_at: now(),
  };
  await db.invoices.put(invoice);
  await db.invoice_items.where("invoice_id").equals(current.id).delete();
  await db.invoice_items.bulkAdd(items);
  await syncCostPrices(db, invoice, items);
  if (collect > 0.009) {
    await db.payments.add(
      await stampMoneyRow(db, {
        id: newId(),
        idempotency_key: newId(),
        invoice_id: invoice.id,
        amount: collect,
        payment_date: localDay(),
        method,
        reference_number: "",
        notes: `تحصيل فرق تعديل الفاتورة ${invoice.invoice_number}`,
        party_type: current.type === "sale" ? "client" : "supplier",
        party_id: invoice.client_id || invoice.supplier_id,
      })
    );
  }
  await logActivity(db, "update", "invoices", invoice.id, invoice.invoice_number, {
    old: { total_amount: current.total_amount, paid_amount: paid, status: current.status },
    new: { total_amount: invoice.total_amount, paid_amount: newPaid, status: invoice.status },
  });
  return { status: "updated", invoice: { ...invoice, items }, collected: collect };
}

export async function setInvoiceStatus(db, { p_invoice_id, p_status }) {
  const current = await loadInvoice(db, p_invoice_id);
  if (!current) fail("الفاتورة غير موجودة");
  if (current.status === p_status) return { status: "already_applied" };
  if (current.status === "cancelled") fail("لا يمكن إعادة تفعيل فاتورة ملغاة");
  if (p_status === "cancelled") {
    const movements = await db.stock_movements
      .where("movement_type")
      .anyOf("return_in", "return_out")
      .toArray();
    const left = remainingQtys(current, movements);
    for (const item of current.items) {
      const quantity = left[item.id];
      await moveStock(db, item.product_id, current.type === "sale" ? quantity : -quantity, {
        reference_type: "invoice",
        reference_id: current.id,
        notes: `إلغاء فاتورة ${current.invoice_number}`,
      });
    }
  }
  await db.invoices.update(p_invoice_id, { status: p_status, updated_at: now() });
  await logActivity(db, "update", "invoices", p_invoice_id, current.invoice_number, {
    old: { status: current.status },
    new: { status: p_status },
  });
  return { status: "updated" };
}

export async function recordReturn(db, args) {
  const { p_return_id, p_invoice_id, p_lines, p_reason } = args;
  if (!p_return_id) fail("p_return_id is required");
  if (await db.invoice_returns.get(p_return_id)) return { status: "already_applied" };
  const invoice = await loadInvoice(db, p_invoice_id);
  if (!invoice) fail("الفاتورة غير موجودة");
  if (invoice.status === "cancelled") fail("لا يمكن تسجيل مرتجع على فاتورة ملغاة");
  if (!p_lines?.length) fail("المرتجع لازم يحتوي على بند واحد على الأقل");

  const client = invoice.type === "sale" && (await db.clients.get(invoice.client_id));
  const method = isWalkInName(client?.name) ? "cash" : args.p_refund_method || "credit";
  const movements = await db.stock_movements
    .where("movement_type")
    .anyOf("return_in", "return_out")
    .toArray();
  const left = remainingQtys(invoice, movements);
  const qtys = {};
  for (const line of p_lines) {
    const quantity = num(line.quantity);
    if (!(quantity > 0)) fail("كمية المرتجع لازم تكون أكبر من صفر");
    qtys[line.invoice_item_id] = num((qtys[line.invoice_item_id] || 0) + quantity);
  }

  for (const [itemId, quantity] of Object.entries(qtys)) {
    const item = invoice.items.find((i) => i.id === itemId);
    if (!item) fail("البند غير موجود في الفاتورة");
    if (quantity > num(left[itemId]))
      fail(`الكمية المطلوبة أكبر من المتبقي القابل للإرجاع (${left[itemId]})`);
    await db.invoice_items.update(itemId, {
      returned_quantity: num((item.returned_quantity || 0) + quantity),
    });
    if (!item.product_id) continue;
    const type = invoice.type === "sale" ? "return_in" : "return_out";
    await moveStock(db, item.product_id, invoice.type === "sale" ? quantity : -quantity, {
      movement_type: type,
      reference_type: "return",
      reference_id: p_return_id,
      quantity,
      unit_cost: num(item.total_price / item.quantity),
    });
  }

  const result = computeReturn(invoice, qtys);
  const total = num(result.total_amount);
  const value = num(result.value);
  const paid = +invoice.paid_amount || 0;
  const excess = num(Math.max(0, paid - total));
  const newPaid = Math.min(paid, total);
  if (excess > 0.005) {
    if (method === "cash") {
      if (!(await getOpenSession(db))) fail("لا توجد جلسة خزنة مفتوحة — افتح الخزنة أولاً لتنفيذ رد نقدي");
      await db.cash_vouchers.add(
        await stampMoneyRow(db, {
          id: newId(),
          type: invoice.type === "sale" ? "payment" : "receipt",
          amount: excess,
          voucher_date: localDay(),
          party_name: `مرتجع فاتورة ${invoice.invoice_number}`,
          method: "cash",
          notes: `رد نقدي من الخزنة — مرتجع ${p_return_id}`,
        })
      );
    } else {
      await db.payments.add(
        await stampMoneyRow(db, {
          id: newId(),
          idempotency_key: `${p_return_id}:credit`,
          invoice_id: null,
          amount: excess,
          payment_date: localDay(),
          method: "other",
          reference_number: "",
          notes: `رصيد ناتج عن مرتجع فاتورة ${invoice.invoice_number}`,
          party_type: invoice.type === "sale" ? "client" : "supplier",
          party_id: invoice.client_id || invoice.supplier_id,
        })
      );
    }
  }

  await db.invoices.update(invoice.id, {
    subtotal: num(result.subtotal),
    discount_amount: result.discount_amount,
    tax_amount: num(result.tax_amount),
    total_amount: total,
    paid_amount: newPaid,
    status: newPaid >= total ? "paid" : statusFor(total, newPaid, invoice.status),
    notes: `${invoice.notes || ""} | مرتجع: ${p_reason || "بدون سبب محدد"}`,
    updated_at: now(),
  });
  await db.invoice_returns.add({
    id: p_return_id,
    invoice_id: invoice.id,
    reason: p_reason || null,
    total_amount: value,
    created_at: now(),
  });
  await logActivity(db, "create", "invoice_returns", p_return_id, `مرتجع ${invoice.invoice_number}`);
  return {
    status: "applied",
    return_value: value,
    credit_issued: method === "cash" ? 0 : excess,
    cash_refunded: method === "cash" ? excess : 0,
    new_total_amount: total,
    new_paid_amount: newPaid,
  };
}

export async function cancelReturn(db, { p_return_id }) {
  if (!p_return_id) fail("p_return_id is required");
  const entry = await db.invoice_returns.get(p_return_id);
  if (!entry) return { status: "already_cancelled" };
  const invoice = await loadInvoice(db, entry.invoice_id);
  if (!invoice) fail("الفاتورة غير موجودة");
  if (invoice.status === "cancelled") fail("لا يمكن إلغاء مرتجع على فاتورة ملغاة");
  const isSale = invoice.type === "sale";
  const returnsCount = await db.invoice_returns.where("invoice_id").equals(invoice.id).count();

  const moved = new Map();
  const movements = await db.stock_movements
    .filter((m) => m.reference_type === "return" && m.reference_id === p_return_id && m.product_id)
    .toArray();
  for (const m of movements) moved.set(m.product_id, num((moved.get(m.product_id) || 0) + m.quantity));

  const restore = {};
  for (const [productId, quantity] of moved) {
    let rest = quantity;
    const items = invoice.items
      .filter((i) => i.product_id === productId && i.returned_quantity > 0)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const item of items) {
      if (rest <= 0) break;
      const take = Math.min(item.returned_quantity - (restore[item.id] || 0), rest);
      if (take <= 0) continue;
      restore[item.id] = num((restore[item.id] || 0) + take);
      rest = num(rest - take);
    }
    if (rest > 0.0001) fail("تعذّر تحديد بنود هذا المرتجع — لا يمكن إلغاؤه تلقائيًا");
  }
  for (const item of invoice.items.filter((i) => !i.product_id && i.returned_quantity > 0)) {
    if (returnsCount > 1) fail("على الفاتورة مرتجعات أخرى لبنود خدمات — لا يمكن إلغاء هذا المرتجع تلقائيًا");
    restore[item.id] = item.returned_quantity;
  }
  if (!Object.keys(restore).length) fail("لا توجد بنود مرتبطة بهذا المرتجع — لا يمكن إلغاؤه تلقائيًا");

  let gross = 0;
  let itemsSubtotal = 0;
  for (const item of invoice.items) {
    const restored = restore[item.id] || 0;
    const unit = item.unit_price * (1 - (item.discount_percent || 0) / 100);
    gross += restored * unit;
    itemsSubtotal += (item.quantity - ((item.returned_quantity || 0) - restored)) * unit;
  }
  const subtotal = invoice.subtotal + gross;
  if (Math.abs(itemsSubtotal - subtotal) > 0.1)
    fail("إجمالي البنود لا يطابق الفاتورة — لا يمكن إلغاء المرتجع تلقائيًا");
  if (
    invoice.subtotal > 0.005 &&
    Math.abs((gross * invoice.total_amount) / invoice.subtotal - entry.total_amount) > 0.1
  )
    fail("قيمة المرتجع المحسوبة لا تطابق المسجلة — لا يمكن إلغاؤه تلقائيًا");

  const total = num(invoice.total_amount + entry.total_amount);
  const discount = Math.min(
    Math.max(num(subtotal - total / (1 + (invoice.tax_rate || 0) / 100)), 0),
    subtotal
  );
  const paid = +invoice.paid_amount || 0;

  for (const [productId, quantity] of moved) {
    await moveStock(db, productId, isSale ? -quantity : quantity, {
      reference_type: "return_cancel",
      reference_id: p_return_id,
      notes: `إلغاء مرتجع فاتورة ${invoice.invoice_number}`,
    });
  }
  for (const item of invoice.items) {
    if (restore[item.id]) {
      await db.invoice_items.update(item.id, {
        returned_quantity: num(item.returned_quantity - restore[item.id]),
      });
    }
  }
  await db.invoices.update(invoice.id, {
    subtotal: num(subtotal),
    discount_amount: num(discount),
    tax_amount: num(total - (subtotal - discount)),
    total_amount: total,
    status: statusFor(total, paid, invoice.status),
    notes: `${invoice.notes || ""} | إلغاء مرتجع`,
    updated_at: now(),
  });

  const refundNote = `رد نقدي من الخزنة — مرتجع ${p_return_id}`;
  const vouchers = await db.cash_vouchers.filter((v) => v.notes === refundNote).toArray();
  const credits = await db.payments.where("idempotency_key").equals(`${p_return_id}:credit`).toArray();
  await db.invoice_returns.delete(p_return_id);
  await logActivity(
    db,
    "delete",
    "invoice_returns",
    p_return_id,
    `إلغاء مرتجع فاتورة ${invoice.invoice_number} بقيمة ${entry.total_amount}`
  );
  return {
    status: "cancelled",
    invoice_id: invoice.id,
    return_value: entry.total_amount,
    new_total_amount: total,
    cash_refund_outstanding: num(vouchers.reduce((s, v) => s + +v.amount, 0)),
    credit_outstanding: num(credits.reduce((s, p) => s + +p.amount, 0)),
  };
}
