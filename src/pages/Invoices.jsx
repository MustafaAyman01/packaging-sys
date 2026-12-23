import { useMemo, useState } from "react";
import { ProductPicker } from "../components/ProductPicker";
import { PartyPicker } from "../components/PartyPicker";
import { StatusBadge } from "../components/StatusBadge";
import { printInvoiceBySize } from "../features/print/printInvoiceBySize";
import { PrintSizeModal } from "../components/PrintSizeModal";
import { generateId, fc, fd, today, round2, nextSequenceNumber } from "../utils/format";
import { STATUS_LABELS, TYPE_LABELS, PAYMENT_METHODS } from "../constants/labels";
import { fetchNextInvoiceNumber } from "../services/sync";
import { sb, SUPABASE_ENABLED } from "../services/supabaseClient";
import { t } from "../i18n";
import { getPartyBalance } from "../utils/balance";
import { remainingQtys, hasReturns, computeReturn } from "../utils/returns";
import { buildReturnEntries } from "../utils/returnEntries";
import { printReturn } from "../features/print/printReturn";
import { ReturnViewModal } from "../components/ReturnViewModal";
import { isHardenedBackend, isInvoiceFlowsReady } from "../services/backend";
import {
  resolveInitialPayment,
  toRpcItems,
  isWalkInCreditSale,
  walkInOutstanding,
  isMissingRpc,
} from "../utils/invoiceFlows";
import { isWalkInClient } from "../utils/walkIn";

export function Invoices({ data, update, updateStock, toast, org, lang, refreshData, canCancelReturns }) {
  const [quickPayBusy, setQuickPayBusy] = useState(false);
  const [quickPayKey, setQuickPayKey] = useState(() => generateId());
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [dueFilter, setDueFilter] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [viewInv, setViewInv] = useState(null);
  const [printTarget, setPrintTarget] = useState(null);
  const [returnInv, setReturnInv] = useState(null);
  const [returnQtys, setReturnQtys] = useState({});
  const [returnBusy, setReturnBusy] = useState(false);
  const [returnId, setReturnId] = useState(null);
  const [newInvoiceId, setNewInvoiceId] = useState(null);
  const [form, setForm] = useState({});
  const [items, setItems] = useState([]);
  const [originalItems, setOriginalItems] = useState([]);
  const [quickPay, setQuickPay] = useState({
    amount: "",
    method: "cash",
    reference_number: "",
    notes: "",
  });
  const [kindFilter, setKindFilter] = useState("");
  const [viewReturn, setViewReturn] = useState(null);
  const [collectMethod, setCollectMethod] = useState("cash");
  const returnEntries = useMemo(
    () => buildReturnEntries(data),
    [data.invoices, data.invoice_returns, data.stock_movements, data.products]
  );
  const returnedInvoiceIds = useMemo(() => new Set(returnEntries.map((r) => r.invoice.id)), [returnEntries]);
  const partyNameOf = (type, clientId, supplierId) =>
    type === "sale"
      ? data.clients.find((c) => c.id === clientId)?.name
      : data.suppliers.find((s) => s.id === supplierId)?.name;
  const returnPartyName = (r) => partyNameOf(r.type, r.party_id, r.party_id);
  const openView = (inv) => {
    setViewInv(inv);
    setQuickPay({
      amount: (inv.total_amount - inv.paid_amount).toFixed(2),
      method: "cash",
      reference_number: "",
      notes: "",
    });
  };
  const soonCutoff = (() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
  })();
  const filtered = data.invoices
    .filter(
      (i) =>
        (!search ||
          i.invoice_number.includes(search) ||
          (i.client_id && data.clients.find((c) => c.id === i.client_id)?.name.includes(search)) ||
          (i.supplier_id && data.suppliers.find((s) => s.id === i.supplier_id)?.name.includes(search))) &&
        (!typeFilter || i.type === typeFilter) &&
        (!statusFilter || i.status === statusFilter)
    )
    .filter((i) => {
      if (!dueFilter || dueFilter === "sort_due") return true;
      const notSettled = !["paid", "cancelled"].includes(i.status);
      if (!i.due_date || !notSettled) return false;
      if (dueFilter === "overdue") return i.due_date < today();
      if (dueFilter === "soon") return i.due_date >= today() && i.due_date <= soonCutoff;
      return true;
    })
    .sort((a, b) => {
      if (dueFilter === "sort_due" || dueFilter === "overdue" || dueFilter === "soon") {
        return (a.due_date || "9999").localeCompare(b.due_date || "9999");
      }
      return b.invoice_date.localeCompare(a.invoice_date) || (b.created_at || "").localeCompare(a.created_at || "");
    });
  const shownReturns =
    kindFilter === "invoices" || statusFilter || dueFilter
      ? []
      : returnEntries.filter(
          (r) =>
            (!typeFilter || r.type === typeFilter) &&
            (!search ||
              r.number.includes(search) ||
              r.invoice.invoice_number.includes(search) ||
              returnPartyName(r)?.includes(search))
        );
  let rows = kindFilter === "returns" ? [] : filtered.map((inv) => ({ inv, date: inv.invoice_date, at: inv.created_at }));
  if (shownReturns.length) {
    rows = rows
      .concat(shownReturns.map((ret) => ({ ret, date: ret.date, at: ret.created_at })))
      .sort((a, b) => b.date.localeCompare(a.date) || (b.at || "").localeCompare(a.at || ""));
  }
  const newInvNum = (type) => {
    const prefix = type === "sale" ? "INV" : "PUR";
    const year = new Date().getFullYear();
    const yearPrefix = `${prefix}-${year}-`;
    return nextSequenceNumber(
      yearPrefix,
      data.invoices.filter((i) => i.type === type).map((i) => i.invoice_number)
    );
  };
  const openNew = (type = "sale") => {
    setForm({
      type,
      invoice_number: newInvNum(type),
      invoice_date: today(),
      due_date: today(),
      client_id: "",
      supplier_id: "",
      discount_amount: 0,
      tax_rate: 14,
      status: "confirmed",
      payment_method: "cash",
      notes: "",
    });
    setNewInvoiceId(generateId());
    setItems([
      {
        id: generateId(),
        product_id: "",
        quantity: 1,
        unit_price: 0,
        discount_percent: 0,
        total_price: 0,
      },
    ]);
    setOriginalItems([]);
    setShowModal(true);
    if (org?.id) {
      fetchNextInvoiceNumber(org.id, type).then((num) => {
        setForm((f) => (f.type === type && !f.id ? { ...f, invoice_number: num } : f));
      });
    }
  };
  // فرق الزيادة اللي لازم يتحصّل وقت تعديل فاتورة «عميل نقدي» (ما يتسابش آجل)
  const walkInEditDue = (totalAmount) => {
    if (!form.id || form.type !== "sale") return 0;
    if (!isWalkInClient(data.clients.find((c) => c.id === form.client_id))) return 0;
    const saved = data.invoices.find((i) => i.id === form.id);
    // نفس شرط السيرفر: الزيادة في الإجمالي أو تغيير العميل لعميل نقدي
    const increased = totalAmount > (+saved?.total_amount || 0) + 0.01;
    if (!increased && saved?.client_id === form.client_id) return 0;
    const due = round2(totalAmount - (+saved?.paid_amount || 0));
    return due > 0.01 ? due : 0;
  };
  const cancelReturn = async (entry) => {
    if (returnBusy) return;
    if (
      !confirm(
        `هتلغي المرتجع ${entry.number} بقيمة ${fc(entry.value)}؟\nالفاتورة والمخزون هيرجعوا زي ما كانوا قبل المرتجع، وبعدها تقدر تعدّل الفاتورة أو تسجّل مرتجع جديد.`
      )
    )
      return;
    setReturnBusy(true);
    try {
      if (!(await isHardenedBackend())) {
        toast("⚠️ إلغاء المرتجع غير متاح قبل تحديث قاعدة البيانات");
        return;
      }
      const { data: result, error } = await sb.rpc("cancel_invoice_return", { p_return_id: entry.id });
      if (error) {
        toast(
          isMissingRpc(error)
            ? "⚠️ إلغاء المرتجع محتاج تحديث قاعدة البيانات (migration 20261219000000)"
            : `⚠️ ${error.message}`
        );
        return;
      }
      const notes = [];
      if (+result.cash_refund_outstanding > 0)
        notes.push(`اتصرف رد نقدي ${fc(result.cash_refund_outstanding)} — هيظهر كمتبقي على الفاتورة لحد ما تحصّله`);
      if (+result.credit_outstanding > 0)
        notes.push(`على الطرف رصيد دائن ${fc(result.credit_outstanding)} من المرتجع — استخدمه في سداد الفاتورة`);
      toast(`تم إلغاء المرتجع ✓${notes.length ? " — " + notes.join(" — ") : ""}`);
      setViewReturn(null);
      refreshData && (await refreshData());
    } catch (e) {
      toast(`⚠️ ${e.message}`);
    } finally {
      setReturnBusy(false);
    }
  };
  const openEdit = (inv) => {
    if (inv.status === "cancelled") {
      toast("⚠️ لا يمكن تعديل فاتورة ملغاة");
      return;
    }
    if (hasReturns(inv, data.stock_movements)) {
      toast("⚠️ لا يمكن تعديل فاتورة عليها مرتجع");
      return;
    }
    setCollectMethod("cash");
    setForm({
      id: inv.id,
      type: inv.type,
      invoice_number: inv.invoice_number,
      invoice_date: inv.invoice_date,
      due_date: inv.due_date,
      client_id: inv.client_id || "",
      supplier_id: inv.supplier_id || "",
      discount_amount: inv.discount_amount || 0,
      tax_rate: inv.tax_rate ?? 14,
      status: inv.status,
      notes: inv.notes || "",
      paid_amount: inv.paid_amount || 0,
      created_at: inv.created_at,
    });
    const invItems = (inv.items || []).map((i) => ({ ...i }));
    setItems(invItems.length ? invItems : [
      { id: generateId(), product_id: "", quantity: 1, unit_price: 0, discount_percent: 0, total_price: 0 },
    ]);
    setOriginalItems((inv.items || []).map((i) => ({ ...i })));
    setShowModal(true);
  };
  const calcTotals = (items, discount, taxRate) => {
    const subtotal = items.reduce((s, i) => s + (i.total_price || 0), 0);
    const disc = +discount || 0;
    const taxable = subtotal - disc;
    const tax = taxable * (+taxRate / 100);
    return {
      subtotal,
      tax_amount: tax,
      total_amount: taxable + tax,
    };
  };
  const updateItem = (id, field, val) =>
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        const updated = {
          ...item,
          [field]: val,
        };
        if (field === "product_id") {
          const prod = data.products.find((p) => p.id === val);
          updated.unit_price = prod ? (form.type === "purchase" ? prod.cost_price : prod.sale_price) : 0;
        }
        updated.total_price =
          (updated.quantity || 0) * (updated.unit_price || 0) * (1 - (updated.discount_percent || 0) / 100);
        return updated;
      })
    );
  const openReturn = (inv) => {
    if (inv.status === "cancelled") {
      toast("⚠️ لا يمكن تسجيل مرتجع على فاتورة ملغاة");
      return;
    }
    setReturnQtys({});
    setReturnId(generateId());
    setReturnInv(inv);
  };
  const closeReturn = () => {
    setReturnInv(null);
    setReturnQtys({});
  };
  const saveReturn = async () => {
    if (returnBusy) return;
    const inv = returnInv;
    const linesToReturn = (inv.items || [])
      .map((item) => ({
        item,
        qty: +returnQtys[item.id] || 0,
      }))
      .filter((l) => l.qty > 0);
    if (linesToReturn.length === 0) {
      toast("⚠️ ادخل كمية مرتجعة لبند واحد على الأقل");
      return;
    }
    const left = remainingQtys(inv, data.stock_movements);
    const overLimit = linesToReturn.find((l) => l.qty > left[l.item.id]);
    if (overLimit) {
      toast(`⚠️ الكمية المرتجعة من "${overLimit.item.product_name}" أكبر من المتبقي القابل للإرجاع`);
      return;
    }
    setReturnBusy(true);
    try {
      if (await isHardenedBackend()) {
        const since = new Date(Date.now() - 2 * 60 * 1000).toISOString();
        const { data: result, error } = await sb.rpc("record_invoice_return", {
          p_return_id: returnId,
          p_invoice_id: inv.id,
          p_lines: linesToReturn.map((l) => ({ invoice_item_id: l.item.id, quantity: l.qty })),
          p_reason: null,
          p_refund_method: "credit",
        });
        if (error) throw error;
        toast(
          result.status === "already_applied"
            ? "تم رصد هذا المرتجع مسبقًا ✓"
            : `تم تسجيل المرتجع بقيمة ${fc(result.return_value)} وتحديث الفاتورة ✓`
        );
        closeReturn();
        setViewInv(null);
        refreshData &&
          (await refreshData({
            invoiceIds: [inv.id],
            stockProductIds: linesToReturn.map((l) => l.item.product_id),
            since,
            sinceTables: ["stock_movements", "payments", "cash_vouchers", "invoice_returns"],
          }));
      } else {
        saveReturnLocal(inv, linesToReturn);
      }
    } catch (e) {
      toast(`⚠️ ${e.message}`);
    } finally {
      setReturnBusy(false);
    }
  };
  const saveReturnLocal = (inv, linesToReturn) => {
    const sessionNote = `مرتجع فاتورة ${inv.invoice_number} — ${fd(today())}`;
    const newMovements = linesToReturn.map(({ item, qty }) => {
      const effectiveUnitPrice = item.quantity > 0 ? item.total_price / item.quantity : 0;
      if (item.product_id) updateStock(item.product_id, inv.type === "sale" ? qty : -qty);
      return {
        id: generateId(),
        product_id: item.product_id,
        movement_type: inv.type === "sale" ? "return_in" : "return_out",
        quantity: qty,
        unit_cost: effectiveUnitPrice,
        reference_type: "return",
        notes: `${sessionNote} (${item.product_name})`,
        created_at: today(),
      };
    });
    update("stock_movements", [...data.stock_movements, ...newMovements]);

    const { value, ...totals } = computeReturn(
      inv,
      Object.fromEntries(linesToReturn.map((l) => [l.item.id, l.qty]))
    );
    const updatedInvoice = {
      ...inv,
      ...totals,
      status: inv.paid_amount >= totals.total_amount ? "paid" : inv.status,
      notes: `${inv.notes ? inv.notes + "\n" : ""}${sessionNote}: ${fc(value)}`,
    };
    update(
      "invoices",
      data.invoices.map((i) => (i.id === inv.id ? updatedInvoice : i))
    );
    toast(`تم تسجيل المرتجع بقيمة ${fc(value)} وتحديث الفاتورة ✓`);
    closeReturn();
    if (viewInv?.id === inv.id) setViewInv(updatedInvoice);
  };
  const syncCostPrices = async (invoiceItems, invoiceId, invoiceDate) => {
    const newPrices = {};
    invoiceItems.forEach((i) => {
      if (i.product_id && +i.unit_price >= 0) newPrices[i.product_id] = +i.unit_price;
    });
    const isLatestPurchaseFor = (pid) =>
      !data.invoices.some(
        (o) =>
          o.id !== invoiceId &&
          o.type === "purchase" &&
          o.status !== "cancelled" &&
          (o.invoice_date || "") > (invoiceDate || "") &&
          (o.items || []).some((it) => it.product_id === pid)
      );
    let changed = false;
    const nextProducts = data.products.map((p) => {
      const price = newPrices[p.id];
      if (price === undefined || Math.abs((p.cost_price || 0) - price) < 0.0001) return p;
      if (!isLatestPurchaseFor(p.id)) return p;
      changed = true;
      return { ...p, cost_price: price };
    });
    if (changed) await update("products", nextProducts);
  };

  const saveInvoiceAtomic = async (totals, isEdit) => {
    const isSale = form.type === "sale";
    if (!(isSale ? form.client_id : form.supplier_id)) {
      toast(isSale ? "⚠️ اختر العميل" : "⚠️ اختر المورد");
      return;
    }
    if (isEdit && originalItems.some((i) => !i.product_id)) {
      toast("⚠️ فواتير المقاول (بنود بدون منتج) تُعدَّل من شاشة أوامر التصنيع");
      return;
    }
    const rpcItems = toRpcItems(items);
    const pricedItems = items.filter((i) => i.product_id);
    const since = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const productIds = [
      ...new Set(
        [...rpcItems.map((i) => i.product_id), ...originalItems.map((i) => i.product_id)].filter(Boolean)
      ),
    ];
    const common = {
      p_client_id: isSale ? form.client_id : null,
      p_supplier_id: isSale ? null : form.supplier_id,
      p_invoice_date: form.invoice_date || today(),
      p_due_date: form.due_date || null,
      p_discount_amount: +form.discount_amount || 0,
      p_tax_rate: +form.tax_rate || 0,
      p_notes: form.notes || "",
      p_items: rpcItems,
    };
    let invoiceId = form.id;
    try {
      if (isEdit) {
        const current = data.invoices.find((i) => i.id === form.id);
        const collect = walkInEditDue(totals.total_amount);
        const { error } = await sb.rpc("update_invoice_with_effects", {
          p_invoice_id: form.id,
          ...common,
          p_expected_updated_at: current?.updated_at || null,
          ...(collect > 0 ? { p_collect_amount: collect, p_collect_method: collectMethod } : {}),
        });
        if (error) {
          if (collect > 0 && isMissingRpc(error)) {
            toast("⚠️ تحصيل فرق التعديل محتاج تحديث قاعدة البيانات (migration 20261219000000)");
            return;
          }
          throw error;
        }
      } else {
        const paid = resolveInitialPayment(form, totals.total_amount);
        const client = data.clients.find((c) => c.id === form.client_id);
        if (isWalkInCreditSale({ type: form.type, client, total: totals.total_amount, paid })) {
          toast("⚠️ البيع على «عميل نقدي» لازم يتسدد بالكامل — اختر عميلًا مسجّلًا للبيع الآجل أو الجزئي");
          return;
        }
        invoiceId = newInvoiceId || generateId();
        const { data: result, error } = await sb.rpc("create_invoice_with_effects", {
          p_invoice_id: invoiceId,
          p_type: form.type,
          ...common,
          p_payment: paid > 0.009 ? { amount: paid, method: form.payment_method || "cash" } : null,
          p_initial_status: form.status === "confirmed" ? "confirmed" : null,
        });
        if (error) throw error;
        if (result?.status === "already_applied") toast("تم حفظ هذه الفاتورة مسبقًا ✓");
      }
      if (form.type === "purchase" && SUPABASE_ENABLED) await syncCostPrices(pricedItems, invoiceId, form.invoice_date);
      setShowModal(false);
      toast(isEdit ? "تم تحديث الفاتورة ✓" : "تم حفظ الفاتورة ✓");
      refreshData &&
        (await refreshData({
          invoiceIds: [invoiceId],
          stockProductIds: productIds,
          since,
          sinceTables: ["stock_movements", "payments"],
        }));
    } catch (e) {
      toast(`⚠️ ${e.message}`);
      if (e.code === "40001" && form.id) refreshData && refreshData({ invoiceIds: [form.id] });
    }
  };

  const saveInvoice = async () => {
    if (saving) return;
    if (!items.some((i) => i.product_id)) return;
    const isEdit = !!form.id;
    let flowsReady;
    try {
      flowsReady = await isInvoiceFlowsReady();
    } catch (e) {
      toast(`⚠️ تعذر الاتصال بالسيرفر، حاول مرة أخرى: ${e.message}`);
      return;
    }
    const dupNumber =
      !flowsReady &&
      data.invoices.some(
        (i) => i.invoice_number === form.invoice_number && i.type === form.type && i.id !== form.id
      );
    if (dupNumber) {
      toast("⚠️ رقم الفاتورة ده مستخدم قبل كده، تم توليد رقم جديد");
      if (!isEdit) {
        setForm((f) => ({
          ...f,
          invoice_number: newInvNum(form.type),
        }));
      }
      return;
    }
    const oldQtyMap = {};
    if (isEdit) {
      originalItems.forEach((i) => {
        oldQtyMap[i.product_id] = (oldQtyMap[i.product_id] || 0) + (i.quantity || 0);
      });
    }
    if (form.type === "sale") {
      const shortItems = items
        .filter((i) => i.product_id)
        .filter((item) => {
          const stockQty = data.stock_levels.find((s) => s.product_id === item.product_id)?.quantity || 0;
          const available = stockQty + (oldQtyMap[item.product_id] || 0);
          return available < item.quantity;
        });
      if (shortItems.length > 0) {
        const names = shortItems
          .map((i) => data.products.find((p) => p.id === i.product_id)?.name)
          .join("، ");
        if (
          !confirm(`⚠️ تحذير: المخزون غير كافٍ للمنتجات التالية:\n${names}\nهل تريد الاستمرار وتسجيل العجز؟`)
        )
          return;
      }
    }
    setSaving(true);
    try {
      const totals = calcTotals(items, form.discount_amount, form.tax_rate);
      if (!isEdit) {
        if (form.type === "sale" && form.client_id) {
          const client = data.clients.find((c) => c.id === form.client_id);
          if (client?.credit_limit) {
            const currentBalance = getPartyBalance(data, "client", form.client_id);
            const projected = currentBalance + totals.total_amount;
            if (projected > client.credit_limit) {
              if (
                !confirm(
                  `⚠️ الفاتورة دي هتخلي رصيد "${client.name}" ${fc(projected)}، وده أكبر من الحد الأقصى المسموح ليه (${fc(
                    client.credit_limit
                  )}). متأكد إنك عايز تكمل؟`
                )
              ) {
                setSaving(false);
                return;
              }
            }
          }
        }
        if (form.type === "purchase" && form.supplier_id) {
          const supplier = data.suppliers.find((s) => s.id === form.supplier_id);
          if (supplier?.credit_limit) {
            const currentBalance = getPartyBalance(data, "supplier", form.supplier_id);
            const projected = currentBalance + totals.total_amount;
            if (projected > supplier.credit_limit) {
              if (
                !confirm(
                  `⚠️ الفاتورة دي هتخلي مديونيتك عند "${supplier.name}" ${fc(
                    projected
                  )}، وده أكبر من الحد الأقصى اللي حددته له (${fc(supplier.credit_limit)}). متأكد إنك عايز تكمل؟`
                )
              ) {
                setSaving(false);
                return;
              }
            }
          }
          if (org?.max_total_payables) {
            const totalPayablesNow = data.suppliers.reduce(
              (s, sup) => s + Math.max(0, getPartyBalance(data, "supplier", sup.id)),
              0
            );
            const projectedTotal = totalPayablesNow + totals.total_amount;
            if (projectedTotal > org.max_total_payables) {
              if (
                !confirm(
                  `⚠️ الفاتورة دي هتخلي إجمالي مديونيتك على كل الموردين ${fc(
                    projectedTotal
                  )}، وده أكبر من الحد الأقصى العام اللي حددته لنفسك (${fc(
                    org.max_total_payables
                  )}). متأكد إنك عايز تكمل؟`
                )
              ) {
                setSaving(false);
                return;
              }
            }
          }
        }
      }
      if (flowsReady) {
        await saveInvoiceAtomic(totals, isEdit);
        return;
      }
      const invoiceItems = items
        .filter((i) => i.product_id)
        .map((i) => {
          const prod = data.products.find((p) => p.id === i.product_id);
          return {
            ...i,
            product_name: prod?.name || "",
            product_sku: prod?.sku || "",
          };
        });
      const previousPaidForEdit = isEdit ? data.invoices.find((i) => i.id === form.id)?.paid_amount || 0 : 0;
      if (isEdit && previousPaidForEdit > totals.total_amount + 0.01) {
        toast(
          `⚠️ الإجمالي الجديد (${fc(totals.total_amount)}) أقل من المدفوع (${fc(
            previousPaidForEdit
          )}) — عدّل أو احذف الدفعات من شاشة المدفوعات أولًا`
        );
        return;
      }
      const localCollect = isEdit ? walkInEditDue(totals.total_amount) : 0;
      const resolvedPaidAmount = isEdit
        ? Math.min(previousPaidForEdit, totals.total_amount) + localCollect
        : resolveInitialPayment(form, totals.total_amount);
      if (
        isWalkInCreditSale({
          type: form.type,
          client: data.clients.find((c) => c.id === form.client_id),
          total: totals.total_amount,
          paid: resolvedPaidAmount,
        }) &&
        (!isEdit ||
          totals.total_amount > (data.invoices.find((i) => i.id === form.id)?.total_amount || 0) + 0.01)
      ) {
        toast("⚠️ البيع على «عميل نقدي» لازم يتسدد بالكامل — اختر عميلًا مسجّلًا للبيع الآجل أو الجزئي");
        return;
      }
      const resolvedStatus = isEdit
        ? resolvedPaidAmount >= totals.total_amount - 0.01
          ? "paid"
          : resolvedPaidAmount > 0
            ? "partial"
            : form.status === "paid" || form.status === "partial"
              ? "draft"
              : form.status
        : form.status;

      if (isEdit) {
        const previousInvoices = data.invoices;
        const inv = {
          ...form,
          ...totals,
          paid_amount: resolvedPaidAmount,
          status: resolvedStatus,
          items: invoiceItems,
          updated_at: new Date().toISOString(),
        };
        const errors = await update(
          "invoices",
          previousInvoices.map((i) => (i.id === form.id ? inv : i))
        );
        if (!errors || !errors.length) {
          const newQtyMap = {};
          invoiceItems.forEach((i) => {
            newQtyMap[i.product_id] = (newQtyMap[i.product_id] || 0) + (i.quantity || 0);
          });
          const allProductIds = new Set([...Object.keys(oldQtyMap), ...Object.keys(newQtyMap)]);
          allProductIds.forEach((pid) => {
            const delta = (newQtyMap[pid] || 0) - (oldQtyMap[pid] || 0);
            if (delta !== 0) {
              updateStock(pid, form.type === "sale" ? -delta : delta);
            }
          });
          if (form.type === "purchase") await syncCostPrices(invoiceItems, form.id, form.invoice_date);
          if (localCollect > 0.009) {
            await update("payments", [
              ...data.payments,
              {
                id: generateId(),
                invoice_id: form.id,
                amount: localCollect,
                payment_date: today(),
                method: collectMethod,
                reference_number: "",
                notes: `تحصيل فرق تعديل الفاتورة ${form.invoice_number}`,
              },
            ]);
          }
          setShowModal(false);
          toast("تم تحديث الفاتورة ✓");
          return;
        }
        await update("invoices", previousInvoices);
        toast(`⚠️ فشل تحديث الفاتورة ولم يتم تعديل المخزون: ${errors[0]?.message || "خطأ غير معروف"}`);
        return;
      }

      let invoiceNumber = form.invoice_number;
      let errors = [];
      let attempt = 0;
      const previousInvoices = data.invoices;
      if (org?.id) {
        invoiceNumber = await fetchNextInvoiceNumber(org.id, form.type);
      }
      while (attempt < 3) {
        const inv = {
          ...form,
          ...totals,
          invoice_number: invoiceNumber,
          id: generateId(),
          paid_amount: resolvedPaidAmount,
          items: invoiceItems,
          created_at: new Date().toISOString(),
        };
        errors = await update("invoices", [...previousInvoices, inv]);
        if (!errors || !errors.length) {
          invoiceItems.forEach((item) => {
            updateStock(item.product_id, form.type === "sale" ? -item.quantity : item.quantity);
          });
          if (form.type === "purchase") await syncCostPrices(invoiceItems, inv.id, inv.invoice_date);
          if (resolvedPaidAmount > 0.009) {
            const payment = {
              id: generateId(),
              invoice_id: inv.id,
              amount: resolvedPaidAmount,
              payment_date: inv.invoice_date || today(),
              method: form.payment_method || "cash",
              reference_number: "",
              notes: "",
            };
            await update("payments", [...data.payments, payment]);
          }
          setShowModal(false);
          toast("تم حفظ الفاتورة ✓");
          return;
        }
        await update("invoices", previousInvoices);
        const isDupNumber = /invoice_number|duplicate key/i.test(errors[0].message || "");
        if (isDupNumber && org?.id) {
          invoiceNumber = await fetchNextInvoiceNumber(org.id, form.type);
          attempt++;
          continue;
        }
        break;
      }
      toast(`⚠️ فشل حفظ الفاتورة ولم يتم تعديل المخزون: ${errors[0]?.message || "خطأ غير معروف"}`);
      setForm((f) => ({ ...f, invoice_number: invoiceNumber }));
    } finally {
      setSaving(false);
    }
  };

  const changeStatus = async (inv, newStatus) => {
    if (newStatus === "cancelled" && !confirm("هتلغي الفاتورة؟ ده هيرجع المخزون.")) return;
    if (!SUPABASE_ENABLED) {
      const { error } = await sb.rpc("set_invoice_status_with_effects", {
        p_invoice_id: inv.id,
        p_status: newStatus,
      });
      if (error) {
        toast(`⚠️ ${error.message}`);
        return;
      }
      await refreshData();
      setViewInv((v) => (v ? { ...v, status: newStatus } : null));
      toast("تم تغيير الحالة ✓");
      return;
    }
    const errors = await update(
      "invoices",
      data.invoices.map((i) => {
        if (i.id !== inv.id) return i;
        return {
          ...i,
          status: newStatus,
        };
      })
    );
    if (errors && errors.length) {
      toast(`⚠️ فشل تغيير الحالة، لم يتم تعديل المخزون: ${errors[0].message}`);
      return;
    }
    if (newStatus === "cancelled") {
      const left = remainingQtys(inv, data.stock_movements);
      (inv.items || []).forEach((item) => {
        if (item.product_id && left[item.id] > 0)
          updateStock(item.product_id, inv.type === "sale" ? left[item.id] : -left[item.id]);
      });
    }
    setViewInv((v) =>
      v
        ? {
            ...v,
            status: newStatus,
          }
        : null
    );
    toast("تم تغيير الحالة ✓");
  };

  const markFullyPaid = async (inv) => {
    if (quickPayBusy) return;
    const due = round2(inv.total_amount - inv.paid_amount);
    if (due <= 0.009) {
      await update(
        "invoices",
        data.invoices.map((i) => (i.id === inv.id ? { ...i, status: "paid" } : i))
      );
      setViewInv((v) => (v ? { ...v, status: "paid" } : null));
      toast("تم تحديث الحالة ✓");
      return;
    }
    if (!sb) {
      await update("payments", [
        ...data.payments,
        {
          id: generateId(),
          invoice_id: inv.id,
          amount: due,
          payment_date: today(),
          method: quickPay.method || "cash",
          reference_number: "",
          notes: "",
        },
      ]);
      await update(
        "invoices",
        data.invoices.map((i) =>
          i.id === inv.id ? { ...i, paid_amount: inv.total_amount, status: "paid" } : i
        )
      );
      setViewInv((v) => (v ? { ...v, paid_amount: inv.total_amount, status: "paid" } : null));
      toast("تم تسجيل الدفعة ✓");
      return;
    }
    setQuickPayBusy(true);
    try {
      const { error } = await sb.rpc("record_payment", {
        p_idempotency_key: generateId(),
        p_party_type: null,
        p_party_id: null,
        p_amount: due,
        p_payment_date: today(),
        p_method: quickPay.method || "cash",
        p_reference_number: "",
        p_notes: "سداد المتبقي بالكامل",
        p_allocations: [{ id: generateId(), invoice_id: inv.id, amount: due }],
      });
      if (error) throw error;
      setViewInv((v) => (v ? { ...v, paid_amount: v.total_amount, status: "paid" } : null));
      toast("تم تسجيل الدفعة وتحديد الفاتورة كمدفوعة ✓");
      refreshData && (await refreshData({ invoiceIds: [inv.id] }));
    } catch (e) {
      toast(`⚠️ ${e.message}`);
      refreshData && refreshData({ invoiceIds: [inv.id] });
    }
    setQuickPayBusy(false);
  };

  const submitQuickPay = async (inv) => {
    if (quickPayBusy) return;
    if (!quickPay.amount || +quickPay.amount <= 0) return;
    const due = round2(inv.total_amount - inv.paid_amount);
    const amount = round2(Math.min(+quickPay.amount, due));
    if (amount <= 0) {
      toast("⚠️ الفاتورة مسددة بالكامل");
      return;
    }
    setQuickPayBusy(true);
    try {
      const { data: result, error } = await sb.rpc("record_payment", {
        p_idempotency_key: quickPayKey,
        p_party_type: null,
        p_party_id: null,
        p_amount: amount,
        p_payment_date: today(),
        p_method: quickPay.method || "cash",
        p_reference_number: quickPay.reference_number || "",
        p_notes: quickPay.notes || "",
        p_allocations: [{ id: generateId(), invoice_id: inv.id, amount }],
      });
      if (error) throw error;
      const newPaid = inv.paid_amount + amount;
      const newStatus = newPaid >= inv.total_amount - 0.01 ? "paid" : "partial";
      setViewInv((v) => (v ? { ...v, paid_amount: Math.min(newPaid, v.total_amount), status: newStatus } : null));
      setQuickPay({
        amount: "",
        method: "cash",
        reference_number: "",
        notes: "",
      });
      setQuickPayKey(generateId());
      toast(result?.status === "already_applied" ? "تم تسجيل هذه الدفعة مسبقًا ✓" : "تم تسجيل الدفعة ✓");
      refreshData && (await refreshData({ invoiceIds: [inv.id] }));
    } catch (e) {
      toast(`⚠️ ${e.message}`);
      refreshData && refreshData({ invoiceIds: [inv.id] });
    }
    setQuickPayBusy(false);
  };
  const totals = calcTotals(items, form.discount_amount, form.tax_rate);
  const viewRemaining = viewInv ? viewInv.total_amount - viewInv.paid_amount : 0;
  const clientTotalDue =
    viewInv && viewInv.type === "sale" && viewInv.client_id
      ? data.invoices
          .filter(
            (i) => i.type === "sale" && i.client_id === viewInv.client_id && i.status !== "cancelled"
          )
          .reduce((s, i) => s + Math.max(0, i.total_amount - i.paid_amount), 0)
      : 0;
  const walkOut = walkInOutstanding(data);
  return (
    <div>
      {walkOut.count > 0 && (
        <div
          className="alert alert-warning"
          style={{ marginBottom: 12, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}
        >
          <span style={{ flex: 1 }}>
            ⚠️ فيه {walkOut.count} فاتورة على «عميل نقدي» عليها متبقي {fc(walkOut.total)} — مش بتظهر في
            مديونيات العملاء. افتح الفاتورة وسجّل الدفعة من هنا.
          </span>
          <button className="btn btn-secondary btn-sm" onClick={() => setSearch("عميل نقدي")}>
            عرض الفواتير
          </button>
        </div>
      )}
      <div
        className="filter-row"
        style={{
          marginBottom: 16,
        }}
      >
        <div
          className="search-bar"
          style={{
            flex: 1,
          }}
        >
          <span className="search-icon">🔍</span>
          <input
            placeholder="بحث برقم الفاتورة أو اسم العميل..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoComplete="off"
          />
        </div>
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          style={{
            width: 140,
          }}
        >
          <option value="">كل الأنواع</option>
          {Object.entries(TYPE_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          style={{
            width: 140,
          }}
        >
          <option value="">كل الحالات</option>
          {Object.entries(STATUS_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select
          value={dueFilter}
          onChange={(e) => setDueFilter(e.target.value)}
          style={{
            width: 170,
          }}
        >
          <option value="">كل مواعيد الاستحقاق</option>
          <option value="overdue">⚠️ متأخرة عن الاستحقاق</option>
          <option value="soon">⏳ قريبة الاستحقاق (٧ أيام)</option>
          <option value="sort_due">↕️ ترتيب حسب الاستحقاق</option>
        </select>
        <button className="btn btn-primary" onClick={() => openNew("sale")}>
          + فاتورة مبيعات
        </button>
        <button className="btn btn-secondary" onClick={() => openNew("purchase")}>
          + فاتورة مشتريات
        </button>
      </div>
      <div
        data-ro-allow
        role="group"
        aria-label="عرض الفواتير أو المرتجعات"
        style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}
      >
        {[
          ["", "الكل"],
          ["invoices", "الفواتير فقط"],
          ["returns", `↩ المرتجعات (${returnEntries.length})`],
        ].map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`btn btn-sm ${kindFilter === value ? "btn-primary" : "btn-secondary"}`}
            aria-pressed={kindFilter === value}
            onClick={() => {
              setKindFilter(value);
              if (value === "returns") {
                setStatusFilter("");
                setDueFilter("");
              }
            }}
          >
            {label}
          </button>
        ))}
        {(statusFilter || dueFilter) && returnEntries.length > 0 && (
          <span style={{ color: "var(--text3)", fontSize: 12 }}>المرتجعات مخفية مع فلتر الحالة أو الاستحقاق</span>
        )}
      </div>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>{t("common", "invoice_number", lang)}</th>
              <th>{t("common", "type", lang)}</th>
              <th>{t("common", "client_supplier", lang)}</th>
              <th>{t("common", "date", lang)}</th>
              <th>{t("common", "due", lang)}</th>
              <th>{t("common", "total", lang)}</th>
              <th>{t("common", "paid", lang)}</th>
              <th>{t("common", "remaining", lang)}</th>
              <th>{t("common", "status", lang)}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ inv, ret }) => {
              if (ret) {
                const retStyle = { color: "var(--return-text)", fontWeight: 600 };
                return (
                  <tr key={ret.id} style={{ background: "var(--return-bg)" }}>
                    <td style={{ ...retStyle, borderInlineStart: "4px solid var(--return-text)" }}>
                      ↩ {ret.number}
                      <div style={{ fontSize: 11, fontWeight: 400, color: "var(--text3)" }}>
                        من فاتورة {ret.invoice.invoice_number}
                        {ret.invoice.status === "cancelled" && " (ملغاة)"}
                      </div>
                    </td>
                    <td>
                      <span className="badge badge-return">
                        {ret.type === "sale" ? "مرتجع بيع" : "مرتجع شراء"}
                      </span>
                    </td>
                    <td>{returnPartyName(ret) || "—"}</td>
                    <td>{fd(ret.date)}</td>
                    <td>—</td>
                    <td style={retStyle}>
                      <bdi dir="ltr">−</bdi> {fc(ret.value)}
                      {ret.estimated && <div style={{ fontSize: 11, fontWeight: 400 }}>تقديرية</div>}
                    </td>
                    <td>—</td>
                    <td>—</td>
                    <td>
                      <span className="badge badge-return">مرتجع</span>
                    </td>
                    <td>
                      <div className="table-actions" data-ro-allow>
                        <button className="btn btn-secondary btn-sm" onClick={() => setViewReturn(ret)}>
                          {t("actions", "view", lang)}
                        </button>
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => printReturn(ret, returnPartyName(ret), org)}
                          title="طباعة المرتجع"
                        >
                          🖨️
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              }
              const party = partyNameOf(inv.type, inv.client_id, inv.supplier_id);
              const overdue = inv.due_date < today() && !["paid", "cancelled"].includes(inv.status);
              const dueSoon =
                !overdue &&
                inv.due_date &&
                inv.due_date <= soonCutoff &&
                !["paid", "cancelled"].includes(inv.status);
              const rowRemaining = Math.max(0, inv.total_amount - inv.paid_amount);
              return (
                <tr
                  key={inv.id}
                  style={
                    overdue
                      ? {
                          background: "var(--red-bg)",
                        }
                      : dueSoon
                      ? {
                          background: "var(--amber-bg)",
                        }
                      : {}
                  }
                >
                  <td
                    style={{
                      fontWeight: 500,
                    }}
                  >
                    {inv.invoice_number}
                    {returnedInvoiceIds.has(inv.id) && (
                      <div style={{ fontSize: 11, fontWeight: 400, color: "var(--return-text)" }}>
                        الإجمالي بعد خصم المرتجع
                      </div>
                    )}
                    {overdue && (
                      <span
                        style={{
                          color: "var(--red)",
                          fontSize: 11,
                          marginRight: 6,
                        }}
                      >
                        متأخر
                      </span>
                    )}
                    {dueSoon && (
                      <span
                        style={{
                          color: "var(--amber)",
                          fontSize: 11,
                          marginRight: 6,
                        }}
                      >
                        قريب الاستحقاق
                      </span>
                    )}
                  </td>
                  <td>
                    <span className="tag">{TYPE_LABELS[inv.type]}</span>
                  </td>
                  <td>{party || "—"}</td>
                  <td>{fd(inv.invoice_date)}</td>
                  <td
                    style={{
                      color: overdue ? "var(--red)" : dueSoon ? "var(--amber)" : "inherit",
                    }}
                  >
                    {fd(inv.due_date)}
                  </td>
                  <td
                    style={{
                      fontWeight: 500,
                    }}
                  >
                    {fc(inv.total_amount)}
                  </td>
                  <td>{fc(inv.paid_amount)}</td>
                  <td
                    style={{
                      fontWeight: rowRemaining > 0.01 ? 600 : 400,
                      color: rowRemaining > 0.01 ? "var(--red)" : "var(--text3)",
                    }}
                  >
                    {rowRemaining > 0.01 ? fc(rowRemaining) : "—"}
                  </td>
                  <td>
                    <StatusBadge status={inv.status} />
                  </td>
                  <td>
                    <div className="table-actions">
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => openView(inv)}
                      >
                        {t("actions", "view", lang)}
                      </button>
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => setPrintTarget(inv)}
                        title="طباعة الفاتورة"
                      >
                        🖨️
                      </button>
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => openEdit(inv)}
                      >
                        ✏️ تعديل
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="empty-state">
            <div className="icon">📄</div>
            <p>{kindFilter === "returns" ? "لا توجد مرتجعات مطابقة" : "لا توجد فواتير"}</p>
          </div>
        )}
      </div>
      {showModal && (
        <div className="modal-overlay">
          <div className="modal modal-lg">
            <div className="modal-header">
              <span className="modal-title">
                {form.id
                  ? `✏️ تعديل فاتورة ${form.type === "sale" ? "مبيعات" : "مشتريات"}`
                  : form.type === "sale"
                  ? "🛒 فاتورة مبيعات جديدة"
                  : "📦 فاتورة مشتريات جديدة"}
              </span>
              <button className="close-btn" onClick={() => setShowModal(false)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="form-row form-row-3">
                <div className="form-group">
                  <label>رقم الفاتورة</label>
                  <input
                    value={form.invoice_number || ""}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        invoice_number: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="form-group">
                  <label>تاريخ الفاتورة</label>
                  <input
                    type="date"
                    value={form.invoice_date || ""}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        invoice_date: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="form-group">
                  <label>تاريخ الاستحقاق</label>
                  <input
                    type="date"
                    value={form.due_date || ""}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        due_date: e.target.value,
                      })
                    }
                  />
                </div>
              </div>
              {form.type === "sale" ? (
                <div className="form-group">
                  <label>العميل</label>
                  <PartyPicker
                    parties={data.clients}
                    value={form.client_id}
                    onSelect={(id) =>
                      setForm({
                        ...form,
                        client_id: id,
                      })
                    }
                    placeholder="ابحث باسم العميل أو التليفون..."
                  />
                </div>
              ) : (
                <div className="form-group">
                  <label>المورد</label>
                  <PartyPicker
                    parties={data.suppliers}
                    value={form.supplier_id}
                    onSelect={(id) =>
                      setForm({
                        ...form,
                        supplier_id: id,
                      })
                    }
                    placeholder="ابحث باسم المورد أو التليفون..."
                  />
                </div>
              )}
              <div
                style={{
                  height: 1,
                  background: "var(--border)",
                  margin: "16px 0",
                }}
              />
              <div className="section-title">📋 بنود الفاتورة</div>
              <table
                className="inv-table"
                style={{
                  marginBottom: 10,
                }}
              >
                <thead>
                  <tr>
                    <th>{t("common", "product", lang)}</th>
                    <th>{t("common", "quantity", lang)}</th>
                    <th>{t("common", "price", lang)}</th>
                    <th>{t("common", "discount_pct", lang)}</th>
                    <th>{t("common", "total", lang)}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.id}>
                      <td
                        style={{
                          width: "35%",
                        }}
                      >
                        <ProductPicker
                          lang={lang}
                          products={data.products}
                          units={data.units}
                          value={item.product_id}
                          onSelect={(pid) => updateItem(item.id, "product_id", pid)}
                          data={data}
                          update={update}
                          toast={toast}
                        />
                      </td>
                      <td
                        style={{
                          width: "12%",
                        }}
                      >
                        <input
                          type="number"
                          min="1"
                          value={item.quantity}
                          onChange={(e) => updateItem(item.id, "quantity", +e.target.value)}
                        />
                      </td>
                      <td
                        style={{
                          width: "16%",
                        }}
                      >
                        <input
                          type="number"
                          value={item.unit_price}
                          onChange={(e) => updateItem(item.id, "unit_price", +e.target.value)}
                        />
                      </td>
                      <td
                        style={{
                          width: "10%",
                        }}
                      >
                        <input
                          type="number"
                          min="0"
                          max="100"
                          value={item.discount_percent}
                          onChange={(e) => updateItem(item.id, "discount_percent", +e.target.value)}
                        />
                      </td>
                      <td
                        style={{
                          width: "15%",
                          fontWeight: 500,
                        }}
                      >
                        {fc(item.total_price)}
                      </td>
                      <td>
                        <button
                          className="btn btn-danger btn-sm"
                          onClick={() => setItems(items.filter((i) => i.id !== item.id))}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button
                className="btn btn-secondary btn-sm"
                style={{
                  marginBottom: 16,
                }}
                onClick={() =>
                  setItems([
                    ...items,
                    {
                      id: generateId(),
                      product_id: "",
                      quantity: 1,
                      unit_price: 0,
                      discount_percent: 0,
                      total_price: 0,
                    },
                  ])
                }
              >
                + إضافة بند
              </button>
              <div className="totals-box">
                <div
                  className="form-row form-row-2"
                  style={{
                    marginBottom: 12,
                  }}
                >
                  <div
                    className="form-group"
                    style={{
                      marginBottom: 0,
                    }}
                  >
                    <label>خصم إجمالي (ج.م)</label>
                    <input
                      type="number"
                      value={form.discount_amount || 0}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          discount_amount: +e.target.value,
                        })
                      }
                    />
                  </div>
                  <div
                    className="form-group"
                    style={{
                      marginBottom: 0,
                    }}
                  >
                    <label>نسبة الضريبة %</label>
                    <input
                      type="number"
                      value={form.tax_rate || 0}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          tax_rate: +e.target.value,
                        })
                      }
                    />
                  </div>
                </div>
                <div className="totals-row">
                  <span>المجموع الفرعي</span>
                  <span>{fc(totals.subtotal)}</span>
                </div>
                <div className="totals-row">
                  <span>الخصم</span>
                  <span
                    style={{
                      color: "var(--green)",
                    }}
                  >
                    - {fc(form.discount_amount || 0)}
                  </span>
                </div>
                <div className="totals-row">
                  <span>الضريبة ({form.tax_rate || 0}%)</span>
                  <span>{fc(totals.tax_amount)}</span>
                </div>
                <div className="totals-row total">
                  <span>الإجمالي النهائي</span>
                  <span
                    style={{
                      color: "var(--accent-text)",
                      fontSize: 17,
                    }}
                  >
                    {fc(totals.total_amount)}
                  </span>
                </div>
              </div>
              <div
                className="form-row form-row-2"
                style={{
                  marginTop: 14,
                }}
              >
                {form.id ? (
                  <div className="form-group">
                    <label>المدفوع</label>
                    <div style={{ fontSize: 13, lineHeight: 1.6 }}>
                      {fc(form.paid_amount || 0)} من {fc(totals.total_amount)}{" "}
                      <StatusBadge status={form.status} />
                      <div style={{ color: "var(--text3)", fontSize: 12 }}>
                        لتعديل المدفوع استخدم الدفعات (سداد/تعديل دفعة) — تعديل الفاتورة لا يغيّره
                      </div>
                      {walkInEditDue(totals.total_amount) > 0 && (
                        <div className="alert alert-warning" style={{ marginTop: 8, fontSize: 12 }}>
                          ⚠️ الفاتورة زادت {fc(walkInEditDue(totals.total_amount))} — «العميل النقدي» لازم يدفعها دلوقتي،
                          وهتتسجّل كدفعة عند الحفظ.
                          <select
                            style={{ marginTop: 6 }}
                            value={collectMethod}
                            onChange={(e) => setCollectMethod(e.target.value)}
                            aria-label="طريقة تحصيل الفرق"
                          >
                            {Object.entries(PAYMENT_METHODS).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="form-group">
                      <label>حالة الفاتورة</label>
                      <select
                        value={form.status || "confirmed"}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            status: e.target.value,
                          })
                        }
                      >
                        {Object.entries(STATUS_LABELS)
                          .filter(([k]) => k !== "cancelled")
                          .map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                      </select>
                    </div>
                    {form.status === "partial" && (
                      <div className="form-group">
                        <label>المبلغ المدفوع</label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={form.paid_amount ?? ""}
                          onChange={(e) =>
                            setForm({
                              ...form,
                              paid_amount: e.target.value,
                            })
                          }
                          placeholder="0.00"
                        />
                      </div>
                    )}
                    {(form.status === "paid" || form.status === "partial") && (
                      <div className="form-group">
                        <label>طريقة الدفع</label>
                        <select
                          value={form.payment_method || "cash"}
                          onChange={(e) => setForm({ ...form, payment_method: e.target.value })}
                        >
                          {Object.entries(PAYMENT_METHODS).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    {form.type === "sale" &&
                      isWalkInCreditSale({
                        type: "sale",
                        client: data.clients.find((c) => c.id === form.client_id),
                        total: totals.total_amount,
                        paid: resolveInitialPayment(form, totals.total_amount),
                      }) && (
                        <div className="alert alert-warning" style={{ gridColumn: "1 / -1", fontSize: 12 }}>
                          ⚠️ «عميل نقدي» لازم يدفع بالكامل — اختر «مدفوعة» أو عميلًا مسجّلًا للبيع
                          الآجل/الجزئي.
                        </div>
                      )}
                  </>
                )}
                <div className="form-group">
                  <label>ملاحظات</label>
                  <textarea
                    value={form.notes || ""}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        notes: e.target.value,
                      })
                    }
                    style={{
                      minHeight: 40,
                    }}
                  />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowModal(false)}>
                {t("actions", "cancel", lang)}
              </button>
              <button className="btn btn-primary" disabled={saving} onClick={saveInvoice}>
                💾 {saving ? "جاري الحفظ..." : form.id ? "تحديث الفاتورة" : "حفظ الفاتورة"}
              </button>
            </div>
          </div>
        </div>
      )}
      {viewInv && (
        <div className="modal-overlay">
          <div className="modal modal-lg">
            <div className="modal-header">
              <span className="modal-title">فاتورة رقم: {viewInv.invoice_number}</span>
              <div
                style={{
                  display: "flex",
                  gap: 8,
                  alignItems: "center",
                }}
              >
                <button className="btn btn-secondary btn-sm" onClick={() => setPrintTarget(viewInv)}>
                  🖨️ طباعة
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    openEdit(viewInv);
                    setViewInv(null);
                  }}
                >
                  ✏️ تعديل
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => openReturn(viewInv)}>
                  🔄 تسجيل مرتجع
                </button>
                <button className="close-btn" onClick={() => setViewInv(null)}>
                  ×
                </button>
              </div>
            </div>
            <div className="modal-body">
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr 1fr",
                  gap: 16,
                  marginBottom: 16,
                }}
              >
                <div>
                  <div
                    style={{
                      fontSize: 11,
                      color: "var(--text3)",
                      marginBottom: 3,
                    }}
                  >
                    التاريخ
                  </div>
                  <div
                    style={{
                      fontWeight: 500,
                    }}
                  >
                    {fd(viewInv.invoice_date)}
                  </div>
                </div>
                <div>
                  <div
                    style={{
                      fontSize: 11,
                      color: "var(--text3)",
                      marginBottom: 3,
                    }}
                  >
                    الاستحقاق
                  </div>
                  <div
                    style={{
                      fontWeight: 500,
                      color:
                        viewInv.due_date < today() && !["paid", "cancelled"].includes(viewInv.status)
                          ? "var(--red)"
                          : "inherit",
                    }}
                  >
                    {fd(viewInv.due_date)}
                  </div>
                </div>
                <div>
                  <div
                    style={{
                      fontSize: 11,
                      color: "var(--text3)",
                      marginBottom: 3,
                    }}
                  >
                    الحالة
                  </div>
                  <StatusBadge status={viewInv.status} />
                </div>
              </div>
              <div
                style={{
                  marginBottom: 16,
                }}
              >
                <div
                  style={{
                    fontSize: 11,
                    color: "var(--text3)",
                    marginBottom: 3,
                  }}
                >
                  {viewInv.type === "sale" ? "العميل" : "المورد"}
                </div>
                <div
                  style={{
                    fontWeight: 600,
                    fontSize: 15,
                  }}
                >
                  {viewInv.type === "sale"
                    ? data.clients.find((c) => c.id === viewInv.client_id)?.name
                    : data.suppliers.find((s) => s.id === viewInv.supplier_id)?.name || "—"}
                </div>
              </div>
              <table className="inv-table">
                <thead>
                  <tr>
                    <th>{t("common", "product", lang)}</th>
                    <th>{t("common", "quantity", lang)}</th>
                    <th>{t("common", "price", lang)}</th>
                    <th>{t("common", "discount_pct", lang)}</th>
                    <th>{t("common", "total", lang)}</th>
                  </tr>
                </thead>
                <tbody>
                  {(viewInv.items || []).map((item) => (
                    <tr key={item.id}>
                      <td>
                        {item.product_name ||
                          data.products.find((p) => p.id === item.product_id)?.name ||
                          "—"}
                      </td>
                      <td>{item.quantity.toLocaleString()}</td>
                      <td>{fc(item.unit_price)}</td>
                      <td>{item.discount_percent}%</td>
                      <td
                        style={{
                          fontWeight: 500,
                        }}
                      >
                        {fc(item.total_price)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="totals-box">
                <div className="totals-row">
                  <span>المجموع الفرعي</span>
                  <span>{fc(viewInv.subtotal)}</span>
                </div>
                {viewInv.discount_amount > 0 && (
                  <div className="totals-row">
                    <span>الخصم</span>
                    <span
                      style={{
                        color: "var(--green)",
                      }}
                    >
                      - {fc(viewInv.discount_amount)}
                    </span>
                  </div>
                )}
                <div className="totals-row">
                  <span>الضريبة ({viewInv.tax_rate}%)</span>
                  <span>{fc(viewInv.tax_amount)}</span>
                </div>
                <div className="totals-row total">
                  <span>الإجمالي النهائي</span>
                  <span
                    style={{
                      color: "var(--accent-text)",
                    }}
                  >
                    {fc(viewInv.total_amount)}
                  </span>
                </div>
                <div
                  className="totals-row"
                  style={{
                    color: "var(--green)",
                  }}
                >
                  <span>✓ المدفوع</span>
                  <span>{fc(viewInv.paid_amount)}</span>
                </div>
                {viewRemaining > 0.01 && (
                  <div
                    className="totals-row"
                    style={{
                      color: "var(--red)",
                      fontWeight: 600,
                    }}
                  >
                    <span>⏳ المتبقي من الفاتورة دي</span>
                    <span>{fc(viewRemaining)}</span>
                  </div>
                )}
                {viewInv.type === "sale" && viewInv.client_id && clientTotalDue > 0.01 && (
                  <div
                    className="totals-row"
                    style={{
                      color: "var(--amber)",
                      fontWeight: 700,
                      borderTop: "1px dashed var(--border2)",
                      marginTop: 4,
                      paddingTop: 8,
                    }}
                  >
                    <span>📌 إجمالي المستحق على العميل (كل الفواتير)</span>
                    <span>{fc(clientTotalDue)}</span>
                  </div>
                )}
              </div>
              {viewInv.notes && (
                <div
                  style={{
                    marginTop: 12,
                    padding: 12,
                    background: "var(--surface2)",
                    borderRadius: 8,
                    fontSize: 13,
                    color: "var(--text2)",
                  }}
                >
                  📝 {viewInv.notes}
                </div>
              )}
              {viewRemaining > 0.01 && viewInv.status !== "cancelled" && (
                <div className="payment-quick">
                  <div className="title">💳 تسجيل دفعة</div>
                  <div className="form-row form-row-3">
                    <div
                      className="form-group"
                      style={{
                        marginBottom: 0,
                      }}
                    >
                      <label>المبلغ (ج.م) *</label>
                      <input
                        type="number"
                        value={quickPay.amount}
                        onChange={(e) =>
                          setQuickPay({
                            ...quickPay,
                            amount: e.target.value,
                          })
                        }
                      />
                    </div>
                    <div
                      className="form-group"
                      style={{
                        marginBottom: 0,
                      }}
                    >
                      <label>طريقة الدفع</label>
                      <select
                        value={quickPay.method}
                        onChange={(e) =>
                          setQuickPay({
                            ...quickPay,
                            method: e.target.value,
                          })
                        }
                      >
                        {Object.entries(PAYMENT_METHODS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div
                      className="form-group"
                      style={{
                        marginBottom: 0,
                      }}
                    >
                      <label>رقم المرجع</label>
                      <input
                        value={quickPay.reference_number}
                        onChange={(e) =>
                          setQuickPay({
                            ...quickPay,
                            reference_number: e.target.value,
                          })
                        }
                      />
                    </div>
                  </div>
                  <div
                    style={{
                      marginTop: 10,
                      textAlign: "left",
                    }}
                  >
                    <button className="btn btn-success" onClick={() => submitQuickPay(viewInv)}>
                      ✓ تسجيل الدفعة
                    </button>
                  </div>
                </div>
              )}
              <div
                style={{
                  marginTop: 16,
                }}
              >
                <div className="section-title">تغيير الحالة</div>
                <div
                  style={{
                    display: "flex",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  {viewInv.status !== "confirmed" &&
                    viewInv.status !== "cancelled" &&
                    viewInv.status !== "paid" && (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => changeStatus(viewInv, "confirmed")}
                      >
                        تأكيد الفاتورة
                      </button>
                    )}
                  {viewInv.status !== "paid" && viewInv.status !== "cancelled" && (
                    <button
                      className="btn btn-success btn-sm"
                      disabled={quickPayBusy}
                      onClick={() => markFullyPaid(viewInv)}
                    >
                      ✓ تحديد كمدفوعة بالكامل
                    </button>
                  )}
                  {!["cancelled"].includes(viewInv.status) && (
                    <button
                      className="btn btn-danger btn-sm"
                      onClick={() => changeStatus(viewInv, "cancelled")}
                    >
                      إلغاء الفاتورة
                    </button>
                  )}
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setViewInv(null)}>
                {t("actions", "close", lang)}
              </button>
            </div>
          </div>
        </div>
      )}
      {returnInv && (
        <div className="modal-overlay">
          <div className="modal modal-lg">
            <div className="modal-header">
              <span className="modal-title">🔄 تسجيل مرتجع — فاتورة {returnInv.invoice_number}</span>
              <button className="close-btn" onClick={() => setReturnInv(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div
                className="alert alert-warning"
                style={{
                  marginBottom: 16,
                }}
              >
                حدّد الكمية المرتجعة لكل بند (سيبها فاضية أو صفر لو البند مش هيرجع). هيتحدث المخزون تلقائيًا
                ({returnInv.type === "sale" ? "زيادة" : "نقص"})، وهتتخصم قيمة المرتجع من إجمالي الفاتورة.
              </div>
              <table>
                <thead>
                  <tr>
                    <th>{t("common", "product", lang)}</th>
                    <th>الكمية الأصلية</th>
                    <th>المتبقي</th>
                    <th>سعر الوحدة الفعلي</th>
                    <th>الكمية المرتجعة</th>
                  </tr>
                </thead>
                <tbody>
                  {(returnInv.items || []).map((item) => {
                    const effectiveUnitPrice = item.quantity > 0 ? item.total_price / item.quantity : 0;
                    return (
                      <tr key={item.id}>
                        <td
                          style={{
                            fontWeight: 500,
                          }}
                        >
                          {item.product_name}
                        </td>
                        <td>{item.quantity}</td>
                        <td>{remainingQtys(returnInv, data.stock_movements)[item.id]}</td>
                        <td>{fc(effectiveUnitPrice)}</td>
                        <td>
                          <input
                            type="number"
                            min="0"
                            max={remainingQtys(returnInv, data.stock_movements)[item.id]}
                            value={returnQtys[item.id] ?? ""}
                            onChange={(e) =>
                              setReturnQtys({
                                ...returnQtys,
                                [item.id]: e.target.value,
                              })
                            }
                            style={{
                              width: 90,
                            }}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {(() => {
                const totalReturn = computeReturn(returnInv, returnQtys).value;
                return totalReturn > 0 ? (
                  <div
                    className="totals-row total"
                    style={{
                      marginTop: 14,
                    }}
                  >
                    <span>قيمة المرتجع (بعد الخصم والضريبة)</span>
                    <span>{fc(totalReturn)}</span>
                  </div>
                ) : null;
              })()}
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setReturnInv(null)}>
                {t("actions", "cancel", lang)}
              </button>
              <button className="btn btn-primary" onClick={saveReturn} disabled={returnBusy}>
                تأكيد المرتجع
              </button>
            </div>
          </div>
        </div>
      )}

      {viewReturn && (
        <ReturnViewModal
          entry={viewReturn}
          partyName={returnPartyName(viewReturn)}
          onClose={() => setViewReturn(null)}
          onPrint={() => printReturn(viewReturn, returnPartyName(viewReturn), org)}
          canCancel={!!canCancelReturns && !String(viewReturn.id).startsWith("legacy:")}
          busy={returnBusy}
          onCancel={() => cancelReturn(viewReturn)}
          onOpenInvoice={() => {
            openView(viewReturn.invoice);
            setViewReturn(null);
          }}
        />
      )}

      {printTarget && (
        <PrintSizeModal
          invoiceNumber={printTarget.invoice_number}
          onClose={() => setPrintTarget(null)}
          onSelect={(size) => {
            const target = printTarget;
            setPrintTarget(null);
            printInvoiceBySize(target, data, org, size);
          }}
        />
      )}
    </div>
  );
}
