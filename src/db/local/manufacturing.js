import { findOrderExpenses } from "../../utils/manufacturing.js";
import {
  assertUnlocked,
  fail,
  localDay,
  logActivity,
  moveStock,
  newId,
  now,
  num,
  stampMoneyRow,
} from "./shared.js";

async function billContractor(db, invoiceId, supplierId, orderNumber, date, amount) {
  const id = invoiceId || newId();
  const invoice = await db.invoices.get(id);
  if (!invoice) {
    let number = `MFG-${orderNumber}`;
    if (await db.invoices.where("invoice_number").equals(number).count()) number += `-${newId().slice(0, 4)}`;
    await db.invoices.add({
      id,
      invoice_number: number,
      type: "purchase",
      client_id: null,
      supplier_id: supplierId,
      invoice_date: date,
      due_date: date,
      subtotal: amount,
      discount_amount: 0,
      tax_rate: 0,
      tax_amount: 0,
      total_amount: amount,
      paid_amount: 0,
      status: "confirmed",
      notes: `مصاريف تصنيع لأمر رقم ${orderNumber}`,
      created_at: now(),
      updated_at: now(),
    });
  } else {
    if (invoice.status === "cancelled") fail("فاتورة المقاول ملغاة — لا يمكن إضافة بنود عليها");
    await db.invoices.update(id, {
      subtotal: num(invoice.subtotal + amount),
      total_amount: num(invoice.total_amount + amount),
      status: invoice.status === "paid" ? "partial" : invoice.status,
      updated_at: now(),
    });
  }
  await db.invoice_items.add({
    id: newId(),
    invoice_id: id,
    line_no: await db.invoice_items.where("invoice_id").equals(id).count(),
    product_id: null,
    quantity: 1,
    unit_price: amount,
    discount_percent: 0,
    total_price: amount,
    returned_quantity: 0,
  });
  return id;
}

async function addExpense(db, order, item, date) {
  const title = String(item.title || "").trim();
  const amount = num(item.amount);
  if (!title || !(amount > 0)) fail("كل بند مصاريف يحتاج اسمًا ومبلغًا أكبر من صفر");
  const toContractor = !!(order.contractor_supplier_id && item.toContractor);
  const entry = { id: item.id || newId(), title, amount, toContractor };
  if (toContractor) {
    order.contractor_invoice_id = await billContractor(
      db,
      order.contractor_invoice_id,
      order.contractor_supplier_id,
      order.order_number,
      date,
      amount
    );
  } else {
    entry.expenseId = newId();
    await db.expenses.add(
      await stampMoneyRow(db, {
        id: entry.expenseId,
        title: `${title} — أمر تصنيع ${order.order_number}`,
        amount,
        expense_date: date,
        category: "تصنيع",
        method: "cash",
        manufacturing_order_id: order.id,
      })
    );
  }
  return entry;
}

const mfgMove = (db, order, productId, delta, cost, notes) =>
  moveStock(db, productId, delta, {
    unit_cost: cost,
    reference_type: "manufacturing",
    reference_id: order.id,
    notes,
  });

export async function createOrder(db, { p_order: input, p_allow_shortage }) {
  if (!input.id) fail("order id is required");
  const existing = await db.manufacturing_orders.get(input.id);
  if (existing) return { status: "already_applied", order: existing };
  const quantity = num(input.material_quantity_used);
  const output = num(input.output_quantity);
  if (!(quantity > 0) || !(output > 0)) fail("كمية الخامة وكمية الإنتاج يجب أن تكون أكبر من صفر");
  if (input.material_product_id === input.output_product_id)
    fail("لا يمكن أن تكون الخامة هي نفس المنتج النهائي");
  const material = await db.products.get(input.material_product_id || "");
  if (!material) fail("الخامة غير موجودة");
  if (!(await db.products.get(input.output_product_id || ""))) fail("المنتج النهائي غير موجود");
  const supplierId = input.contractor_supplier_id || null;
  if (supplierId && !(await db.suppliers.get(supplierId))) fail("الجهة المصنّعة غير موجودة");
  const level = await db.stock_levels.where("product_id").equals(material.id).first();
  if (!p_allow_shortage && quantity > (level?.quantity || 0)) fail("رصيد الخامة أقل من الكمية المطلوبة");

  const prefix = `MFG-${new Date().getFullYear()}-`;
  const numbers = (await db.manufacturing_orders.toArray()).map((o) => o.order_number);
  let number = String(input.order_number || "").trim();
  if (!number || numbers.includes(number)) {
    const max = numbers
      .filter((n) => n?.startsWith(prefix))
      .reduce((m, n) => Math.max(m, parseInt(n.slice(prefix.length), 10) || 0), 0);
    number = prefix + String(max + 1).padStart(3, "0");
  }

  const order = {
    id: input.id,
    order_number: number,
    order_date: input.order_date || localDay(),
    material_product_id: material.id,
    material_quantity_used: quantity,
    material_unit_cost: num(material.cost_price),
    output_product_id: input.output_product_id,
    output_quantity: output,
    contractor_supplier_id: supplierId,
    contractor_invoice_id: input.contractor_invoice_id || null,
    notes: input.notes || "",
    costs_externally_recorded: true,
    created_at: now(),
  };
  order.expense_items = [];
  for (const item of input.expense_items || []) {
    order.expense_items.push(await addExpense(db, order, item, order.order_date));
  }
  order.material_cost_total = num(quantity * order.material_unit_cost);
  order.expenses_total = num(order.expense_items.reduce((s, i) => s + i.amount, 0));
  order.total_cost = num(order.material_cost_total + order.expenses_total);
  order.cost_per_unit = num(order.total_cost / output);
  await db.manufacturing_orders.add(order);
  await mfgMove(db, order, material.id, -quantity, order.material_unit_cost, `خامة أمر تصنيع ${number}`);
  await mfgMove(db, order, order.output_product_id, output, order.cost_per_unit, `إنتاج أمر تصنيع ${number}`);
  await db.products.update(order.output_product_id, { cost_price: order.cost_per_unit });
  await logActivity(db, "create", "manufacturing_orders", order.id, number);
  return { status: "applied", order };
}

export async function addOrderExpense(db, { p_order_id, p_item }) {
  const order = await db.manufacturing_orders.get(p_order_id);
  if (!order) fail("أمر التصنيع غير موجود");
  if (!p_item.id) fail("item id is required");
  if ((order.expense_items || []).some((i) => i.id === p_item.id))
    return { status: "already_applied", order };
  const entry = await addExpense(db, order, p_item, localDay());
  order.expense_items = [...(order.expense_items || []), entry];
  order.expenses_total = num((order.expenses_total || 0) + entry.amount);
  order.total_cost = num(order.total_cost + entry.amount);
  order.cost_per_unit = order.output_quantity > 0 ? num(order.total_cost / order.output_quantity) : 0;
  await db.manufacturing_orders.put(order);
  await db.products.update(order.output_product_id, { cost_price: order.cost_per_unit });
  await logActivity(db, "update", "manufacturing_orders", order.id, `${order.order_number} — ${entry.title}`);
  return { status: "applied", order };
}

export async function deleteOrder(db, { p_order_id, p_allow_shortage }) {
  const order = await db.manufacturing_orders.get(p_order_id);
  if (!order) return { status: "already_deleted" };
  const note = `حذف أمر تصنيع ${order.order_number || ""}`;
  const invoice = order.contractor_invoice_id ? await db.invoices.get(order.contractor_invoice_id) : null;
  if (invoice) {
    const linked =
      (await db.payments.where("invoice_id").equals(invoice.id).count()) +
      (await db.invoice_returns.where("invoice_id").equals(invoice.id).count());
    if (invoice.paid_amount > 0 || linked)
      fail("فاتورة المقاول عليها دفعات أو مرتجعات — عالجها من صفحة الفواتير أولاً");
  }

  const moves = await db.stock_movements
    .where("[reference_type+reference_id]")
    .equals(["manufacturing", order.id])
    .toArray();
  const net = new Map();
  for (const m of moves) {
    net.set(
      m.product_id,
      num((net.get(m.product_id) || 0) + (m.movement_type === "in" ? m.quantity : -m.quantity))
    );
  }
  if (!moves.length) {
    net.set(order.material_product_id, -order.material_quantity_used);
    net.set(order.output_product_id, order.output_quantity);
  }
  for (const [productId, applied] of net) {
    const level = await db.stock_levels.where("product_id").equals(productId).first();
    if (!p_allow_shortage && applied > (level?.quantity || 0))
      fail("رصيد المنتج النهائي أقل من الكمية المطلوب خصمها (اتباع منه جزء)");
    await mfgMove(db, order, productId, -applied, 0, note);
  }

  const expenses = await db.expenses.toArray();
  const ids = findOrderExpenses(order, expenses, await db.manufacturing_orders.toArray());
  let deleted = 0;
  let reversed = 0;
  for (const expense of expenses.filter((e) => ids.has(e.id))) {
    try {
      await assertUnlocked(db, expense);
      await db.expenses.delete(expense.id);
      deleted++;
    } catch {
      await db.expenses.add(
        await stampMoneyRow(db, {
          ...expense,
          id: newId(),
          title: `عكس: ${expense.title}`,
          amount: -expense.amount,
          expense_date: localDay(),
          notes: note,
        })
      );
      reversed++;
    }
  }
  await db.manufacturing_orders.delete(order.id);
  if (invoice) {
    await db.invoice_items.where("invoice_id").equals(invoice.id).delete();
    await db.invoices.delete(invoice.id);
  }
  await logActivity(db, "delete", "manufacturing_orders", order.id, order.order_number);
  return {
    status: "applied",
    invoice_id: invoice?.id ?? null,
    expenses_deleted: deleted,
    expenses_reversed: reversed,
    expenses_unmatched: 0,
  };
}
