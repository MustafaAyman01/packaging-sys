import React, { useState, useEffect, useRef } from "react";
import { sb } from "../services/supabaseClient";
import { generateId, fc, fd, today, round2 } from "../utils/format";
import { PAYMENT_METHODS } from "../constants/labels";
import { getPartyBalance } from "../utils/balance";
import { getWalkInClientIds, isWalkInInvoice, isWalkInClient } from "../utils/walkIn";
import { t } from "../i18n";
import { isInvoiceFlowsReady } from "../services/backend";

export function Payments({ data, update, toast, lang, refreshData, myRole }) {
  const [saving, setSaving] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [flowsReady, setFlowsReady] = useState(false);
  useEffect(() => {
    isInvoiceFlowsReady()
      .then(setFlowsReady)
      .catch(() => setFlowsReady(false));
  }, []);
  const canDeletePayment = flowsReady && (myRole === "owner" || myRole === "admin");
  const [idemKey, setIdemKey] = useState(() => generateId());
  const [showModal, setShowModal] = useState(false);
  const [mode, setMode] = useState("invoice");
  const [editingPayment, setEditingPayment] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [methodFilter, setMethodFilter] = useState("");
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [invoicePickerOpen, setInvoicePickerOpen] = useState(false);
  const invoicePickerRef = useRef(null);
  useEffect(() => {
    const onDocClick = (e) => {
      if (invoicePickerRef.current && !invoicePickerRef.current.contains(e.target)) {
        setInvoicePickerOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);
  const [form, setForm] = useState({
    invoice_id: "",
    party_type: "client",
    party_id: "",
    amount: "",
    payment_date: today(),
    method: "cash",
    reference_number: "",
    notes: "",
  });
  const unpaid = data.invoices.filter(
    (i) =>
      (i.type === "sale" || i.type === "purchase") &&
      i.status !== "paid" &&
      i.status !== "cancelled" &&
      i.total_amount > i.paid_amount
  );
  const filteredUnpaid = unpaid.filter((i) => {
    if (!invoiceSearch) return true;
    const q = invoiceSearch.toLowerCase();
    const party =
      i.type === "sale"
        ? data.clients.find((c) => c.id === i.client_id)
        : data.suppliers.find((s) => s.id === i.supplier_id);
    return i.invoice_number.toLowerCase().includes(q) || (party?.name || "").toLowerCase().includes(q);
  });
  const unpaidForParty = (partyType, partyId) => {
    const field = partyType === "client" ? "client_id" : "supplier_id";
    const invType = partyType === "client" ? "sale" : "purchase";
    return data.invoices
      .filter(
        (i) =>
          i.type === invType &&
          i[field] === partyId &&
          i.status !== "cancelled" &&
          i.total_amount > i.paid_amount
      )
      .sort((a, b) => (a.invoice_date || "").localeCompare(b.invoice_date || ""));
  };
  const buildAllocations = (partyType, partyId, totalAmount) => {
    let remaining = totalAmount;
    const allocations = [];
    for (const inv of unpaidForParty(partyType, partyId)) {
      if (remaining <= 0.009) break;
      const due = round2(inv.total_amount - inv.paid_amount);
      const applied = Math.min(due, remaining);
      if (applied <= 0.009) continue;
      remaining = round2(remaining - applied);
      allocations.push({ id: generateId(), invoice_id: inv.id, amount: applied });
    }
    return { allocations, unappliedAmount: remaining };
  };
  const resetForm = () => {
    setShowModal(false);
    setInvoiceSearch("");
    setInvoicePickerOpen(false);
    setIdemKey(generateId());
    setForm({
      invoice_id: "",
      party_type: "client",
      party_id: "",
      amount: "",
      payment_date: today(),
      method: "cash",
      reference_number: "",
      notes: "",
    });
  };
  const savePayment = async () => {
    if (saving) return;
    const amount = round2(+form.amount);
    let partyType = null;
    let partyId = null;
    let allocations = [];
    let unappliedAmount = 0;
    if (mode === "invoice") {
      if (!form.invoice_id || !amount || amount <= 0) {
        toast("لازم تحدد الفاتورة والمبلغ");
        return;
      }
      const inv = data.invoices.find((i) => i.id === form.invoice_id);
      if (!inv) {
        toast("⚠️ الفاتورة غير موجودة");
        return;
      }
      const due = round2(inv.total_amount - inv.paid_amount);
      if (amount > due + 0.01) {
        toast(`⚠️ المبلغ أكبر من المتبقي على الفاتورة (${fc(due)})`);
        return;
      }
      allocations = [{ id: generateId(), invoice_id: inv.id, amount }];
    } else {
      if (!form.party_id || !amount || amount <= 0) {
        toast("لازم تحدد العميل/المورد والمبلغ");
        return;
      }
      partyType = form.party_type;
      partyId = form.party_id;
      ({ allocations, unappliedAmount } = buildAllocations(partyType, partyId, amount));
    }
    setSaving(true);
    const paymentStartedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    try {
      const { data: result, error } = await sb.rpc("record_payment", {
        p_idempotency_key: idemKey,
        p_party_type: partyType,
        p_party_id: partyId,
        p_amount: amount,
        p_payment_date: form.payment_date || today(),
        p_method: form.method || "cash",
        p_reference_number: form.reference_number || "",
        p_notes: form.notes || "",
        p_allocations: allocations,
      });
      if (error) throw error;
      if (result?.status === "already_applied") {
        toast("تم تسجيل هذه الدفعة مسبقًا ✓");
      } else if (mode === "invoice") {
        toast("تم تسجيل الدفعة ✓");
      } else if (unappliedAmount > 0.01) {
        toast(
          `تم توزيع ${fc(amount - unappliedAmount)} على الفواتير المستحقة، وتسجيل ${fc(unappliedAmount)} كمقدم غير مخصص`
        );
      } else {
        toast("تم تسجيل الدفعة وتوزيعها على الفواتير المستحقة تلقائيًا ✓");
      }
      resetForm();
      refreshData &&
        (await refreshData({
          invoiceIds: allocations.map((a) => a.invoice_id),
          since: paymentStartedAt,
          sinceTables: ["payments"],
        }));
    } catch (e) {
      toast(`⚠️ ${e.message}`);
      refreshData && refreshData({ invoiceIds: allocations.map((a) => a.invoice_id) });
    }
    setSaving(false);
  };
  const partyName = (p) => {
    if (p.party_id) {
      const list = p.party_type === "client" ? data.clients : data.suppliers;
      return list.find((x) => x.id === p.party_id)?.name || "—";
    }
    const inv = data.invoices.find((i) => i.id === p.invoice_id);
    if (!inv) return "—";
    const list = inv.type === "sale" ? data.clients : data.suppliers;
    const id = inv.type === "sale" ? inv.client_id : inv.supplier_id;
    return list.find((x) => x.id === id)?.name || "—";
  };
  const openEditPayment = (p) => {
    setEditingPayment(p);
    setEditForm({
      amount: p.amount,
      payment_date: p.payment_date,
      method: p.method,
      reference_number: p.reference_number || "",
      notes: p.notes || "",
    });
  };
  const refreshPayments = (invoiceId) =>
    refreshData && refreshData({ invoiceIds: invoiceId ? [invoiceId] : [], replaceTables: ["payments"] });
  const saveEditPayment = async () => {
    if (editBusy) return;
    const newAmount = +editForm.amount;
    if (!newAmount || newAmount <= 0) {
      toast("لازم تدخل مبلغ صحيح");
      return;
    }
    const p = editingPayment;
    if (p.invoice_id) {
      const invForEdit = data.invoices.find((i) => i.id === p.invoice_id);
      if (invForEdit && invForEdit.paid_amount + (newAmount - p.amount) > invForEdit.total_amount + 0.01) {
        toast("⚠️ المبلغ الجديد يتجاوز إجمالي الفاتورة");
        return;
      }
    }
    let ready = flowsReady;
    if (!ready) {
      try {
        ready = await isInvoiceFlowsReady();
      } catch (e) {
        toast(`⚠️ تعذر الاتصال بالسيرفر، حاول مرة أخرى: ${e.message}`);
        return;
      }
    }
    setEditBusy(true);
    try {
      if (ready) {
        const { error } = await sb.rpc("update_payment_with_effects", {
          p_payment_id: p.id,
          p_amount: newAmount,
          p_payment_date: editForm.payment_date || null,
          p_method: editForm.method || "cash",
          p_reference_number: editForm.reference_number ?? "",
          p_notes: editForm.notes ?? "",
        });
        if (error) throw error;
        await refreshPayments(p.invoice_id);
        setEditingPayment(null);
        toast("تم تعديل الدفعة ✓");
        return;
      }
      const updatedPayment = {
        ...p,
        amount: newAmount,
        payment_date: editForm.payment_date,
        method: editForm.method,
        reference_number: editForm.reference_number,
        notes: editForm.notes,
      };
      const previousPayments = data.payments;
      const payErrors = await update(
        "payments",
        previousPayments.map((pp) => (pp.id === p.id ? updatedPayment : pp))
      );
      if (payErrors && payErrors.length) {
        await update("payments", previousPayments);
        toast(`⚠️ فشل تعديل الدفعة ولم تتغير الفاتورة: ${payErrors[0].message}`);
        return;
      }
      if (p.invoice_id) {
        const delta = newAmount - p.amount;
        if (delta !== 0) {
          const previousInvoices = data.invoices;
          const invErrors = await update(
            "invoices",
            previousInvoices.map((inv) => {
              if (inv.id !== p.invoice_id) return inv;
              const newPaid = Math.max(0, inv.paid_amount + delta);
              return {
                ...inv,
                paid_amount: newPaid,
                status:
                  newPaid >= inv.total_amount
                    ? "paid"
                    : newPaid > 0.009
                      ? "partial"
                      : inv.status === "cancelled"
                        ? "cancelled"
                        : "confirmed",
              };
            })
          );
          if (invErrors && invErrors.length) {
            await update("payments", previousPayments);
            toast(`⚠️ فشل تحديث الفاتورة فتم التراجع عن تعديل الدفعة: ${invErrors[0].message}`);
            return;
          }
        }
      }
      setEditingPayment(null);
      toast("تم تعديل الدفعة ✓");
    } catch (e) {
      toast(`⚠️ ${e.message}`);
    } finally {
      setEditBusy(false);
    }
  };
  const deletePayment = async (p) => {
    if (editBusy) return;
    if (
      !confirm(
        `هتحذف دفعة بمبلغ ${fc(p.amount)}؟ ${
          p.invoice_id ? "هيتخصم المبلغ من المدفوع على الفاتورة وتتحدث حالتها." : ""
        }\nلو الدفعة نقدية وتابعة لجلسة خزنة مقفولة مش هيتم الحذف.`
      )
    )
      return;
    setEditBusy(true);
    try {
      const { error } = await sb.rpc("delete_payment_with_effects", { p_payment_id: p.id });
      if (error) throw error;
      await refreshPayments(p.invoice_id);
      toast("تم حذف الدفعة ✓");
    } catch (e) {
      toast(`⚠️ ${e.message}`);
    } finally {
      setEditBusy(false);
    }
  };
  const walkInIds = getWalkInClientIds(data);
  const isWalkInPayment = (p) => {
    const inv = p.invoice_id ? data.invoices.find((i) => i.id === p.invoice_id) : null;
    return isWalkInInvoice(inv, walkInIds);
  };
  const salePayments = data.payments
    .filter((p) => !isWalkInPayment(p))
    .filter((p) => {
      if (p.party_type === "client") return true;
      if (p.party_type === "supplier") return false;
      const inv = data.invoices.find((i) => i.id === p.invoice_id);
      return !inv || inv.type === "sale";
    });
  const methodTotals = Object.entries(
    salePayments.reduce((acc, p) => {
      const m = p.method || "cash";
      acc[m] = (acc[m] || 0) + p.amount;
      return acc;
    }, {})
  ).sort((a, b) => b[1] - a[1]);
  const totalCollected = salePayments.reduce((s, p) => s + p.amount, 0);
  return (
    <div>
      {unpaid.length > 0 && (
        <div
          className="alert alert-warning"
          style={{
            marginBottom: 16,
          }}
        >
          ⏳ <strong>{unpaid.length} فاتورة</strong> غير مسددة — إجمالي المتبقي:{" "}
          <strong>{fc(unpaid.reduce((s, i) => s + (i.total_amount - i.paid_amount), 0))}</strong>
        </div>
      )}
      <div
        className="stat-grid"
        style={{
          gridTemplateColumns: "repeat(3,1fr)",
          marginBottom: 16,
        }}
      >
        <div className="stat-card">
          <div className="stat-label">إجمالي المحصّل</div>
          <div
            className="stat-value"
            style={{
              fontSize: 17,
              color: "var(--green)",
            }}
          >
            {fc(totalCollected)}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">عدد الدفعات</div>
          <div className="stat-value">{salePayments.length}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">فواتير معلقة</div>
          <div
            className="stat-value"
            style={{
              color: "var(--amber)",
            }}
          >
            {unpaid.length}
          </div>
        </div>
      </div>
      {methodTotals.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          {methodTotals.map(([m, amt]) => (
            <span className="tag" key={m}>
              {PAYMENT_METHODS[m] || m}: {fc(amt)}
            </span>
          ))}
        </div>
      )}
      <div className="filter-row" style={{ marginBottom: 16, justifyContent: "space-between" }}>
        <select
          value={methodFilter}
          onChange={(e) => setMethodFilter(e.target.value)}
          style={{ maxWidth: 220 }}
        >
          <option value="">كل وسائل الدفع</option>
          {Object.entries(PAYMENT_METHODS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <button className="btn btn-primary" onClick={() => setShowModal(true)}>
          + تسجيل دفعة
        </button>
      </div>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>{t("common", "date", lang)}</th>
              <th>{t("common", "party", lang)}</th>
              <th>{t("common", "invoice", lang)}</th>
              <th>{t("common", "amount", lang)}</th>
              <th>{t("common", "payment_method", lang)}</th>
              <th>{t("common", "reference_number", lang)}</th>
              <th>{t("common", "notes", lang)}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {[...data.payments]
              .filter((p) => !isWalkInPayment(p))
              .filter((p) => !methodFilter || p.method === methodFilter)
              .sort((a, b) => b.payment_date.localeCompare(a.payment_date))
              .map((p) => {
                const inv = data.invoices.find((i) => i.id === p.invoice_id);
                return (
                  <tr key={p.id}>
                    <td>{fd(p.payment_date)}</td>
                    <td
                      style={{
                        fontWeight: 500,
                      }}
                    >
                      {partyName(p)}
                    </td>
                    <td
                      style={{
                        fontWeight: 500,
                      }}
                    >
                      {inv?.invoice_number || "—"}
                    </td>
                    <td
                      style={{
                        fontWeight: 600,
                        color: "var(--green)",
                      }}
                    >
                      {fc(p.amount)}
                    </td>
                    <td>
                      <span className="tag">{PAYMENT_METHODS[p.method]}</span>
                    </td>
                    <td>{p.reference_number || "—"}</td>
                    <td
                      style={{
                        color: "var(--text2)",
                        fontSize: 13,
                      }}
                    >
                      {p.notes || "—"}
                    </td>
                    <td>
                      <button className="btn btn-secondary btn-sm" onClick={() => openEditPayment(p)}>
                        ✏️ تعديل
                      </button>
                      {canDeletePayment && (
                        <button
                          className="btn btn-danger btn-sm"
                          style={{ marginInlineStart: 6 }}
                          disabled={editBusy}
                          onClick={() => deletePayment(p)}
                        >
                          🗑️ حذف
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
        {data.payments.length === 0 && (
          <div className="empty-state">
            <div className="icon">💰</div>
            <p>لا توجد مدفوعات</p>
          </div>
        )}
      </div>
      {showModal && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">تسجيل دفعة جديدة</span>
              <button className="close-btn" onClick={() => setShowModal(false)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div
                className="tabs"
                style={{
                  marginBottom: 18,
                }}
              >
                <div
                  className={`tab${mode === "invoice" ? " active" : ""}`}
                  onClick={() => setMode("invoice")}
                >
                  دفعة لفاتورة محددة
                </div>
                <div
                  className={`tab${mode === "account" ? " active" : ""}`}
                  onClick={() => setMode("account")}
                >
                  دفعة على الحساب (عميل/مورد)
                </div>
              </div>
              {mode === "invoice" ? (
                <div className="form-group">
                  <label>الفاتورة *</label>
                  <div
                    ref={invoicePickerRef}
                    style={{
                      position: "relative",
                    }}
                  >
                    <input
                      value={
                        invoicePickerOpen
                          ? invoiceSearch
                          : form.invoice_id
                            ? data.invoices.find((i) => i.id === form.invoice_id)?.invoice_number || ""
                            : ""
                      }
                      onFocus={() => {
                        setInvoicePickerOpen(true);
                        setInvoiceSearch("");
                      }}
                      onChange={(e) => {
                        setInvoiceSearch(e.target.value);
                        setInvoicePickerOpen(true);
                      }}
                      placeholder="اكتب أي رقم أو جزء من رقم الفاتورة أو اسم العميل/المورد..."
                      autoComplete="off"
                    />
                    {invoicePickerOpen && (
                      <div
                        style={{
                          position: "absolute",
                          top: "calc(100% + 4px)",
                          right: 0,
                          left: 0,
                          background: "var(--surface)",
                          border: "1.5px solid var(--border2)",
                          borderRadius: "var(--radius-sm)",
                          boxShadow: "var(--shadow-md)",
                          maxHeight: 260,
                          overflowY: "auto",
                          zIndex: 300,
                        }}
                      >
                        {filteredUnpaid.length === 0 && (
                          <div
                            style={{
                              padding: "12px 14px",
                              fontSize: 13,
                              color: "var(--text3)",
                            }}
                          >
                            لا توجد فواتير مطابقة
                          </div>
                        )}
                        {filteredUnpaid.map((i) => {
                          const party =
                            i.type === "sale"
                              ? data.clients.find((c) => c.id === i.client_id)
                              : data.suppliers.find((s) => s.id === i.supplier_id);
                          return (
                            <div
                              key={i.id}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                setForm({
                                  ...form,
                                  invoice_id: i.id,
                                  amount: (i.total_amount - i.paid_amount).toFixed(2),
                                });
                                setInvoicePickerOpen(false);
                                setInvoiceSearch("");
                              }}
                              style={{
                                padding: "9px 14px",
                                cursor: "pointer",
                                fontSize: 13.5,
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "center",
                                gap: 8,
                                borderBottom: "1px solid var(--border)",
                              }}
                            >
                              <span>
                                <span
                                  style={{
                                    fontWeight: 500,
                                  }}
                                >
                                  {i.invoice_number}
                                </span>
                                <span
                                  className="tag"
                                  style={{
                                    marginRight: 6,
                                    fontSize: 10,
                                  }}
                                >
                                  {i.type === "sale" ? "مبيعات" : "مشتريات"}
                                </span>
                                {party && (
                                  <span
                                    style={{
                                      color: "var(--text3)",
                                      fontSize: 11.5,
                                      marginRight: 8,
                                    }}
                                  >
                                    {party.name}
                                  </span>
                                )}
                              </span>
                              <span
                                style={{
                                  fontSize: 11.5,
                                  color: "var(--amber)",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                متبقي {fc(i.total_amount - i.paid_amount)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <React.Fragment>
                  <div className="form-row form-row-2">
                    <div className="form-group">
                      <label>النوع</label>
                      <select
                        value={form.party_type}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            party_type: e.target.value,
                            party_id: "",
                          })
                        }
                      >
                        <option value="client">عميل</option>
                        <option value="supplier">مورد</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label>{form.party_type === "client" ? "العميل *" : "المورد *"}</label>
                      <select
                        value={form.party_id}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            party_id: e.target.value,
                          })
                        }
                      >
                        <option value="">اختر</option>
                        {(form.party_type === "client"
                          ? data.clients.filter((c) => !isWalkInClient(c))
                          : data.suppliers
                        )
                          .filter((p) => p.is_active)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>
                  {form.party_id &&
                    (() => {
                      const balance = getPartyBalance(data, form.party_type, form.party_id);
                      const isClient = form.party_type === "client";
                      const owesUs = balance > 0.01;
                      const weOwe = balance < -0.01;
                      return (
                        <div
                          className="alert alert-success"
                          style={{
                            marginBottom: 0,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 10,
                            flexWrap: "wrap",
                          }}
                        >
                          <span>
                            {owesUs ? (
                              <React.Fragment>
                                <strong>{fc(balance)}</strong> {isClient ? "مستحق منه" : "مستحق له"}
                              </React.Fragment>
                            ) : weOwe ? (
                              <React.Fragment>
                                <strong>{fc(-balance)}</strong> {isClient ? "له رصيد عندنا" : "لنا رصيد عنده"}
                              </React.Fragment>
                            ) : (
                              "الحساب متصفّر بالفعل"
                            )}
                          </span>
                          {owesUs && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() =>
                                setForm({
                                  ...form,
                                  amount: balance.toFixed(2),
                                })
                              }
                            >
                              💰 صفّر الحساب ({fc(balance)})
                            </button>
                          )}
                        </div>
                      );
                    })()}
                  {form.party_id && (
                    <div
                      style={{
                        fontSize: 12,
                        color: "var(--text3)",
                      }}
                    >
                      سيتم توزيع المبلغ تلقائيًا على أقدم الفواتير المستحقة، وأي مبلغ زيادة يُسجَّل كرصيد له.
                    </div>
                  )}
                </React.Fragment>
              )}
              <div className="form-row form-row-2">
                <div className="form-group">
                  <label>المبلغ *</label>
                  <input
                    type="number"
                    value={form.amount}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        amount: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="form-group">
                  <label>تاريخ الدفع</label>
                  <input
                    type="date"
                    value={form.payment_date}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        payment_date: e.target.value,
                      })
                    }
                  />
                </div>
              </div>
              <div className="form-row form-row-2">
                <div className="form-group">
                  <label>طريقة الدفع</label>
                  <select
                    value={form.method}
                    onChange={(e) =>
                      setForm({
                        ...form,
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
                <div className="form-group">
                  <label>رقم المرجع</label>
                  <input
                    value={form.reference_number}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        reference_number: e.target.value,
                      })
                    }
                  />
                </div>
              </div>
              <div className="form-group">
                <label>ملاحظات</label>
                <textarea
                  value={form.notes}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      notes: e.target.value,
                    })
                  }
                />
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowModal(false)}>
                {t("actions", "cancel", lang)}
              </button>
              <button className="btn btn-primary" disabled={saving} onClick={savePayment}>
                تسجيل
              </button>
            </div>
          </div>
        </div>
      )}
      {editingPayment && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">تعديل دفعة — {partyName(editingPayment)}</span>
              <button className="close-btn" onClick={() => setEditingPayment(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="form-row form-row-2">
                <div className="form-group">
                  <label>المبلغ *</label>
                  <input
                    type="number"
                    value={editForm.amount}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        amount: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="form-group">
                  <label>تاريخ الدفع</label>
                  <input
                    type="date"
                    value={editForm.payment_date}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        payment_date: e.target.value,
                      })
                    }
                  />
                </div>
              </div>
              <div className="form-row form-row-2">
                <div className="form-group">
                  <label>طريقة الدفع</label>
                  <select
                    value={editForm.method}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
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
                <div className="form-group">
                  <label>رقم المرجع</label>
                  <input
                    value={editForm.reference_number}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        reference_number: e.target.value,
                      })
                    }
                  />
                </div>
              </div>
              <div className="form-group">
                <label>ملاحظات</label>
                <textarea
                  value={editForm.notes}
                  onChange={(e) =>
                    setEditForm({
                      ...editForm,
                      notes: e.target.value,
                    })
                  }
                />
              </div>
              {editingPayment.invoice_id && (
                <div className="alert alert-warning">
                  ⚠️ الدفعة دي مربوطة بفاتورة — تعديل المبلغ هيغيّر المبلغ المدفوع وحالة الفاتورة تلقائيًا.
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setEditingPayment(null)}>
                {t("actions", "cancel", lang)}
              </button>
              <button className="btn btn-primary" onClick={saveEditPayment} disabled={editBusy}>
                حفظ التعديل
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
