import { useState, useEffect, useRef } from "react";
import { sb } from "../services/supabaseClient";
import { fc, fd, generateId, today, round2 } from "../utils/format";
import { ProductPicker } from "../components/ProductPicker";
import { PartyPicker } from "../components/PartyPicker";
import { searchSaleInvoices } from "../utils/invoiceSearch";
import { PAYMENT_METHODS } from "../constants/labels";
import { WALK_IN_CLIENT_NAME, isWalkInClient } from "../utils/walkIn";
import { isWalkInCreditSale } from "../utils/invoiceFlows";
import { printReceipt } from "../features/print/printReceipt";
import { addCartLine, withLineIds, quantitiesByProduct, countProducts } from "../utils/cart";
import { playScanSound, unlockScanSound, readMuted, saveMuted } from "../utils/scanSound";
const DEFAULT_CASH_CLIENT_NAME = WALK_IN_CLIENT_NAME;
const DEFAULT_TAX_RATE = 0;

const readDraft = (key) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const CASH_SESSION_COLUMNS =
  "id,status,opened_at,closed_at,opened_by,closed_by,opening_balance,expected_closing_balance,actual_closing_balance,difference,notes";

export function POS({ org, profile, data, update, toast, myRole, refreshData, setPage, viewOnly }) {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState(null);
  const [showOpen, setShowOpen] = useState(false);
  const [openingBalance, setOpeningBalance] = useState("");
  const [openNotes, setOpenNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [lastClosedBalance, setLastClosedBalance] = useState(null);

  const draftKey = `pos_draft:${org?.id || "org"}:${profile?.id || "user"}`;
  const draftRef = useRef(undefined);
  if (draftRef.current === undefined) draftRef.current = readDraft(draftKey) || null;
  const draft = draftRef.current;
  const [cart, setCart] = useState(() => withLineIds(draft?.cart));
  const [soundMuted, setSoundMuted] = useState(readMuted);
  const [addNotice, setAddNotice] = useState(null); // { key, name, lineId? }
  const [barcodeValue, setBarcodeValue] = useState("");
  const barcodeRef = useRef(null);

  const canEditPrice = ["owner", "admin", "accountant", "sales"].includes(myRole);
  const canCloseShift = ["owner", "admin", "accountant"].includes(myRole);

  const loadState = async () => {
    setLoading(true);
    try {
      const { data: openSessions, error } = await sb
        .from("cash_sessions")
        .select(CASH_SESSION_COLUMNS)
        .eq("status", "open")
        .order("opened_at", { ascending: false })
        .limit(1);
      if (error) throw error;
      setSession(openSessions?.[0] || null);

      if (!openSessions?.[0]) {
        const { data: lastClosed } = await sb
          .from("cash_sessions")
          .select("actual_closing_balance")
          .eq("status", "closed")
          .order("closed_at", { ascending: false })
          .limit(1);
        setLastClosedBalance(lastClosed?.[0]?.actual_closing_balance ?? null);
      }
    } catch (e) {
      toast(`⚠️ خطأ في تحميل حالة الخزنة: ${e.message}`);
    }
    setLoading(false);
  };

  useEffect(() => {
    loadState();
  }, []);

  const noticeSeq = useRef(0);
  const addProductToCart = (product) => {
    if (!product || !product.is_active) return;
    const lineId = generateId();
    const makeId = () => lineId;
    setCart((prev) => addCartLine(prev, product, makeId));
    noticeSeq.current += 1;
    setAddNotice({ key: noticeSeq.current, name: product.name, lineId });
    if (!soundMuted) playScanSound();
  };

  // الإشعار بيتجدد مع كل إضافة وبيختفي لوحده
  useEffect(() => {
    if (!addNotice) return;
    const t = setTimeout(() => setAddNotice(null), 1400);
    return () => clearTimeout(t);
  }, [addNotice]);

  useEffect(() => {
    const events = ["pointerdown", "keydown", "touchend"];
    events.forEach((e) => window.addEventListener(e, unlockScanSound));
    return () => events.forEach((e) => window.removeEventListener(e, unlockScanSound));
  }, []);

  const toggleSound = () => {
    const next = !soundMuted;
    setSoundMuted(next);
    saveMuted(next);
    if (!next) playScanSound();
    barcodeRef.current?.focus();
  };

  const handleBarcodeSubmit = (e) => {
    e.preventDefault();
    const code = barcodeValue.trim();
    if (!code) return;
    const product = data.products.find((p) => p.is_active && p.sku?.toLowerCase() === code.toLowerCase());
    if (product) {
      addProductToCart(product);
      setBarcodeValue("");
    } else {
      toast(`⚠️ مفيش منتج بالكود "${code}"`);
      setBarcodeValue("");
    }
  };

  const updateCartLine = (lineId, patch) => {
    setCart((prev) => prev.map((l) => (l.line_id === lineId ? { ...l, ...patch } : l)));
  };

  const removeCartLine = (lineId) => {
    setCart((prev) => prev.filter((l) => l.line_id !== lineId));
  };

  const clearCart = () => {
    if (cart.length && !confirm("تفريغ السلة بالكامل؟")) return;
    setCart([]);
  };

  const availableQty = (productId) => {
    const sl = data.stock_levels.find((x) => x.product_id === productId);
    return sl ? sl.quantity : 0;
  };

  const lineTotal = (l) => l.quantity * l.unit_price * (1 - (l.discount_percent || 0) / 100);
  const cartSubtotal = cart.reduce((s, l) => s + lineTotal(l), 0);
  const cartTotal = cartSubtotal;

  const [showPay, setShowPay] = useState(false);
  const [clientId, setClientId] = useState(draft?.clientId || "");
  const [paidAmount, setPaidAmount] = useState(draft?.paidAmount || "");
  const [payMethod, setPayMethod] = useState(draft?.payMethod || "cash");
  const [saleBusy, setSaleBusy] = useState(false);
  const [pendingInvoiceId, setPendingInvoiceId] = useState(null);
  const [receipt, setReceipt] = useState(null);

  // حفظ مسودة السلة تلقائيًا على الجهاز عشان ترجع زي ما كانت لو الصفحة اتقفلت
  useEffect(() => {
    try {
      if (cart.length === 0) localStorage.removeItem(draftKey);
      else localStorage.setItem(draftKey, JSON.stringify({ cart, clientId, paidAmount, payMethod }));
    } catch {
      /* التخزين المحلي مش متاح */
    }
  }, [cart, clientId, paidAmount, payMethod, draftKey]);

  useEffect(() => {
    if (draft?.cart?.length) toast("تم استرجاع آخر سلة كنت شغال عليها ✓");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ensureDefaultCashClient = async () => {
    const existing = data.clients.find((c) => c.name === DEFAULT_CASH_CLIENT_NAME && c.is_active);
    if (existing) return existing.id;
    const newClient = { id: generateId(), name: DEFAULT_CASH_CLIENT_NAME, is_active: true, type: "retail" };
    await update("clients", [...data.clients, newClient]);
    return newClient.id;
  };

  const openPayModal = async () => {
    if (cart.length === 0) return;
    if (cart.some((l) => !(l.quantity > 0))) {
      toast("⚠️ الكمية لازم تكون أكبر من صفر");
      return;
    }
    const shortages = quantitiesByProduct(cart)
      .map((x) => ({ ...x, have: availableQty(x.product_id) }))
      .filter((x) => x.need > x.have);
    if (
      shortages.length > 0 &&
      !confirm(
        `⚠️ المخزون غير كافٍ للأصناف التالية:\n${shortages
          .map((x) => `${x.name}: المتاح ${x.have} / المطلوب ${x.need}`)
          .join("\n")}\n\nهل تريد الاستمرار في البيع؟ (المخزون هيقف عند صفر)`
      )
    )
      return;
    const defaultClientId = await ensureDefaultCashClient();
    setClientId(defaultClientId);
    setPaidAmount(String(round2(cartTotal)));
    setPayMethod("cash");
    setPendingInvoiceId(generateId());
    setShowPay(true);
  };

  const completeSale = async () => {
    if (saleBusy) return;
    if (!clientId) {
      toast("⚠️ اختار عميل أو خلي العميل النقدي الافتراضي");
      return;
    }
    const paid = +paidAmount || 0;
    const paidToRecord = Math.min(paid, cartTotal);
    // «عميل نقدي» لازم يدفع بالكامل: الدين عليه مش بيظهر في المديونيات ومش ممكن تحصيله منها
    if (
      isWalkInCreditSale({
        type: "sale",
        client: data.clients.find((c) => c.id === clientId),
        total: cartTotal,
        paid: paidToRecord,
      })
    ) {
      toast("⚠️ العميل النقدي لازم يدفع بالكامل — اختار عميل مسجّل لو البيع آجل أو جزئي");
      return;
    }
    const saleStartedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString(); // هامش 2 دقيقة لفرق الساعات
    setSaleBusy(true);
    try {
      const { data: result, error } = await sb.rpc("create_invoice_with_effects", {
        p_invoice_id: pendingInvoiceId,
        p_type: "sale",
        p_client_id: clientId,
        p_supplier_id: null,
        p_invoice_date: today(),
        p_due_date: null,
        p_discount_amount: 0,
        p_tax_rate: DEFAULT_TAX_RATE,
        p_notes: "بيع من نقطة البيع (POS)",
        p_items: cart.map((l) => ({
          product_id: l.product_id,
          quantity: l.quantity,
          unit_price: l.unit_price,
          discount_percent: l.discount_percent || 0,
        })),
        p_payment: paidToRecord > 0 ? { amount: paidToRecord, method: payMethod } : null,
      });
      if (error) throw error;

      setReceipt({
        ...result,
        change: payMethod === "cash" ? Math.max(0, paid - cartTotal) : 0,
        printItems: cart.map((l) => ({
          name: l.name,
          quantity: l.quantity,
          unit_price: l.unit_price,
          total_price: lineTotal(l),
        })),
      });
      setShowPay(false);
      setCart([]);
      toast(result.status === "already_applied" ? "تم رصد هذه العملية مسبقًا ✓" : "تمت عملية البيع ✓");
      // تحديث تدريجي: الفاتورة دي + بنودها + دفعاتها + أرصدة أصناف السلة + حركات المخزون الجديدة فقط
      refreshData &&
        refreshData({
          invoiceIds: [pendingInvoiceId],
          stockProductIds: cart.map((l) => l.product_id),
          since: saleStartedAt,
          sinceTables: ["stock_movements", "payments"],
        });
    } catch (e) {
      toast(`⚠️ ${e.message}`);
    }
    setSaleBusy(false);
  };

  const startNewSale = () => {
    setReceipt(null);
    setPendingInvoiceId(null);
  };

  const [heldSales, setHeldSales] = useState([]);
  const [showHeld, setShowHeld] = useState(false);

  const loadHeldSales = async () => {
    const { data: rows, error } = await sb
      .from("held_sales")
      .select("*")
      .order("created_at", { ascending: false });
    if (!error) setHeldSales(rows || []);
  };

  useEffect(() => {
    if (session) loadHeldSales();
  }, [session]);

  const holdSale = async () => {
    if (cart.length === 0) return;
    try {
      const { error } = await sb.from("held_sales").insert({
        org_id: org?.id,
        held_by: profile?.id,
        cart,
      });
      if (error) throw error;
      setCart([]);
      toast('تم تعليق البيع ✓ — تقدر تسترجعه من "البيعات المعلّقة"');
      await loadHeldSales();
    } catch (e) {
      toast(`⚠️ ${e.message}`);
    }
  };

  const openHeldModal = async () => {
    await loadHeldSales();
    setShowHeld(true);
  };

  const resumeHeldSale = async (held) => {
    if (cart.length > 0 && !confirm("السلة الحالية فيها أصناف — استرجاع البيعة المعلّقة هيستبدلها. تكمل؟"))
      return;
    try {
      const { error } = await sb.from("held_sales").delete().eq("id", held.id);
      if (error) throw error;
      setCart(withLineIds(held.cart));
      setShowHeld(false);
      toast("تم استرجاع البيعة المعلّقة ✓");
      await loadHeldSales();
    } catch (e) {
      toast(`⚠️ ${e.message}`);
    }
  };

  const deleteHeldSale = async (held) => {
    if (!confirm("حذف البيعة المعلّقة دي نهائيًا؟")) return;
    const { error } = await sb.from("held_sales").delete().eq("id", held.id);
    if (!error) {
      toast("تم الحذف");
      await loadHeldSales();
    }
  };

  const [showReturn, setShowReturn] = useState(false);
  const [returnInvoiceQuery, setReturnInvoiceQuery] = useState("");
  const [returnInvoice, setReturnInvoice] = useState(null);
  const [returnQtys, setReturnQtys] = useState({});
  const [returnReason, setReturnReason] = useState("");
  const [returnBusy, setReturnBusy] = useState(false);
  const [pendingReturnId, setPendingReturnId] = useState(null);
  const [refundMethod, setRefundMethod] = useState("cash");
  const returnClient = returnInvoice ? data.clients.find((c) => c.id === returnInvoice.client_id) : null;
  const returnIsWalkIn = isWalkInClient(returnClient);

  const openReturnModal = () => {
    setReturnInvoiceQuery("");
    setReturnInvoice(null);
    setReturnQtys({});
    setReturnReason("");
    setShowReturn(true);
  };

  const matchingInvoices = searchSaleInvoices(data.invoices, data.products, returnInvoiceQuery);

  const selectReturnInvoice = (inv) => {
    setReturnInvoice(inv);
    setReturnInvoiceQuery("");
    setReturnQtys({});
    setPendingReturnId(generateId());
    setRefundMethod("cash");
  };

  const remainingQty = (item) => (item.quantity || 0) - (item.returned_quantity || 0);

  const submitReturn = async () => {
    if (returnBusy) return;
    const returnStartedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const lines = Object.entries(returnQtys)
      .filter(([, qty]) => +qty > 0)
      .map(([invoice_item_id, qty]) => ({ invoice_item_id, quantity: +qty }));
    if (lines.length === 0) {
      toast("⚠️ حدّد كمية مرتجع في بند واحد على الأقل");
      return;
    }
    setReturnBusy(true);
    try {
      const { data: result, error } = await sb.rpc("record_invoice_return", {
        p_return_id: pendingReturnId,
        p_invoice_id: returnInvoice.id,
        p_lines: lines,
        p_reason: returnReason || null,
        p_refund_method: returnIsWalkIn ? "cash" : refundMethod,
      });
      if (error) throw error;
      toast(
        result.status === "already_applied"
          ? "تم رصد هذا المرتجع مسبقًا ✓"
          : `تم تسجيل المرتجع ✓ (قيمة المرتجع: ${fc(result.return_value)}${
              result.cash_refunded > 0
                ? ` — رد نقدي من الخزنة: ${fc(result.cash_refunded)}`
                : result.credit_issued > 0
                  ? ` — رصيد للعميل: ${fc(result.credit_issued)}`
                  : ""
            })`
      );
      setShowReturn(false);
      refreshData &&
        refreshData({
          invoiceIds: [returnInvoice.id],
          stockProductIds: (returnInvoice.items || []).map((it) => it.product_id),
          since: returnStartedAt,
          sinceTables: ["stock_movements", "payments", "cash_vouchers", "invoice_returns"],
        });
    } catch (e) {
      toast(`⚠️ ${e.message}`);
    }
    setReturnBusy(false);
  };

  const openOpenModal = () => {
    setOpeningBalance(lastClosedBalance != null ? String(lastClosedBalance) : "");
    setOpenNotes("");
    setShowOpen(true);
  };

  const submitOpen = async () => {
    if (openingBalance === "" || isNaN(+openingBalance)) {
      toast("⚠️ أدخل رصيد افتتاحي صحيح");
      return;
    }
    setBusy(true);
    try {
      const { error } = await sb.rpc("open_cash_session", {
        p_opening_balance: +openingBalance,
        p_notes: openNotes || null,
      });
      if (error) throw error;
      setShowOpen(false);
      toast("تم فتح الخزنة ✓ يقدر تبدأ البيع دلوقتي");
      await loadState();
    } catch (e) {
      toast(`⚠️ ${e.message}`);
    }
    setBusy(false);
  };

  useEffect(() => {
    if (session && !showPay && !showReturn && !showHeld && !receipt) barcodeRef.current?.focus();
  }, [session, cart.length, showPay, showReturn, showHeld, receipt]);

  const shortcutRef = useRef({});
  shortcutRef.current = {
    session,
    showPay,
    showReturn,
    showHeld,
    receipt,
    cart,
    canEditPrice,
    saleBusy,
    viewOnly,
    openPayModal,
    completeSale,
    startNewSale,
    closePay: () => setShowPay(false),
    closeReturn: () => setShowReturn(false),
    closeHeld: () => setShowHeld(false),
  };
  useEffect(() => {
    const focusEl = (el) => {
      if (el) {
        el.focus();
        if (el.select) el.select();
      }
    };
    const onKey = (e) => {
      const s = shortcutRef.current;
      if (!s.session || s.viewOnly) return;
      const anyModal = s.showPay || s.showReturn || s.showHeld || s.receipt;

      if (e.key === "Escape") {
        e.preventDefault();
        if (s.showPay) s.closePay();
        else if (s.showReturn) s.closeReturn();
        else if (s.showHeld) s.closeHeld();
        else if (s.receipt) s.startNewSale();
        else {
          setBarcodeValue("");
          barcodeRef.current?.focus();
        }
        return;
      }
      if (!/^F(2|4|6|8|9)$/.test(e.key)) return;
      e.preventDefault();

      if (e.key === "F9") {
        if (s.showPay && !s.saleBusy) s.completeSale();
        return;
      }
      if (e.key === "F8") {
        if (!anyModal && s.cart.length > 0) s.openPayModal();
        return;
      }
      if (anyModal) return;
      const last = s.cart[s.cart.length - 1];
      if (e.key === "F2") focusEl(document.querySelector("#pos-search input"));
      if (e.key === "F4" && last) focusEl(document.querySelector(`[data-pos-qty="${last.line_id}"]`));
      if (e.key === "F6" && last && s.canEditPrice)
        focusEl(document.querySelector(`[data-pos-disc="${last.line_id}"]`));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (loading) {
    return <div style={{ padding: 60, textAlign: "center", color: "var(--text3)" }}>جاري التحميل...</div>;
  }

  if (!session) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "60vh" }}>
        <div className="card" style={{ maxWidth: 420, width: "100%" }}>
          <div className="card-body">
            <div className="empty-state" style={{ padding: 20 }}>
              <div className="icon">🗄️</div>
              <p style={{ fontWeight: 600, fontSize: 16 }}>لازم تفتح الخزنة الأول</p>
              <p style={{ fontSize: 13, color: "var(--text3)", marginTop: 4 }}>
                شاشة البيع محتاجة جلسة خزنة مفتوحة عشان تقدر تسجّل أي بيع نقدي
              </p>
              <button className="btn btn-primary" style={{ marginTop: 16 }} onClick={openOpenModal}>
                + فتح الخزنة وبدء البيع
              </button>
            </div>
          </div>
        </div>

        {showOpen && (
          <div className="modal-overlay">
            <div className="modal">
              <div className="modal-header">
                <span className="modal-title">فتح الخزنة</span>
                <button className="close-btn" onClick={() => setShowOpen(false)}>
                  ×
                </button>
              </div>
              <div className="modal-body">
                <div className="form-group">
                  <label>الرصيد الافتتاحي (ج.م) *</label>
                  <input
                    type="number"
                    autoFocus
                    value={openingBalance}
                    onChange={(e) => setOpeningBalance(e.target.value)}
                  />
                  {lastClosedBalance != null && (
                    <div style={{ fontSize: 12, color: "var(--text3)", marginTop: 4 }}>
                      آخر رصيد إقفال كان {fc(lastClosedBalance)} — تم ملؤه تلقائيًا
                    </div>
                  )}
                </div>
                <div className="form-group">
                  <label>ملاحظات</label>
                  <textarea value={openNotes} onChange={(e) => setOpenNotes(e.target.value)} />
                </div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setShowOpen(false)}>
                  إلغاء
                </button>
                <button className="btn btn-primary" disabled={busy} onClick={submitOpen}>
                  {busy ? "جاري الفتح..." : "فتح الخزنة"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      {addNotice && (
        <div key={addNotice.key} className="pos-add-notice" role="status">
          ✓ اتضاف: {addNotice.name}
        </div>
      )}
      <div className="card pos-header-card" style={{ marginBottom: 16 }}>
        <div className="pos-header">
          <div className="pos-header-info">
            <div className="pos-header-name">🧾 {org?.name_ar || org?.name || "نقطة البيع"}</div>
            <span className="tag">🟢 الخزنة مفتوحة — من {fd(session.opened_at)}</span>
            <span className="pos-meta">الكاشير: {profile?.full_name || "—"}</span>
            <span className="pos-meta pos-meta-sm">جلسة #{session.id.slice(0, 8)}</span>
          </div>
          <div className="pos-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-pressed={!soundMuted}
              onClick={toggleSound}
            >
              {soundMuted ? "🔇 الصوت مكتوم" : "🔊 الصوت شغال"}
            </button>
            <button className="btn btn-secondary btn-sm" disabled={cart.length === 0} onClick={holdSale}>
              ⏸️ تعليق البيع
            </button>
            <button className="btn btn-secondary btn-sm" onClick={openHeldModal}>
              📋 البيعات المعلّقة {heldSales.length > 0 ? `(${heldSales.length})` : ""}
            </button>
            <button className="btn btn-return btn-sm" onClick={openReturnModal}>
              ↩️ مرتجع
            </button>
            <button
              className="btn btn-secondary btn-sm"
              disabled={!canCloseShift}
              title={
                canCloseShift ? "الانتقال لشاشة قفل الخزنة" : "قفل الخزنة متاح للمالك/المدير/المحاسب فقط"
              }
              onClick={() => setPage && setPage("cash_register")}
            >
              🔒 قفل الخزنة
            </button>
          </div>
        </div>
      </div>

      <div className="pos-layout">
        <div className="card pos-cart-card">
          <div className="card-body">
            <div className="pos-search-panel">
              <form onSubmit={handleBarcodeSubmit} className="pos-barcode-form">
                <input
                  ref={barcodeRef}
                  autoFocus
                  value={barcodeValue}
                  onChange={(e) => setBarcodeValue(e.target.value)}
                  placeholder="📷 امسح الباركود أو اكتب الكود واضغط Enter"
                  className="pos-barcode-input"
                />
              </form>

              <div className="pos-shortcuts">
                F2 بحث · F4 كمية · F6 خصم · F8 دفع · F9 إتمام البيع · Esc إلغاء/رجوع · Enter بعد التعديل =
                رجوع للباركود
              </div>

              <div id="pos-search" className="pos-picker">
                <ProductPicker
                  products={data.products}
                  units={data.units}
                  value=""
                  onSelect={(pid) => {
                    const p = data.products.find((x) => x.id === pid);
                    if (p) addProductToCart(p);
                  }}
                  placeholder="أو دوّر بالاسم يدويًا..."
                  data={data}
                  update={update}
                  toast={toast}
                />
              </div>
            </div>

            <div className="pos-cart-title">
              <span>سلة البيع</span>
              <span className="pos-cart-count">{countProducts(cart)} صنف</span>
            </div>
            <table
              className="pos-cart-table"
              onKeyDown={(e) => {
                if (e.key === "Enter" && e.target.tagName === "INPUT") {
                  e.preventDefault();
                  barcodeRef.current?.focus();
                }
              }}
            >
              <thead>
                <tr>
                  <th>المنتج</th>
                  <th>الكود</th>
                  <th>الكمية</th>
                  <th>السعر</th>
                  <th>خصم %</th>
                  <th>الإجمالي</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {cart.map((l) => (
                  <tr
                    key={l.line_id}
                    className={`pos-cart-row${addNotice?.lineId === l.line_id ? " pos-row-new" : ""}`}
                  >
                    <td className="pos-cell-name" style={{ fontWeight: 500 }}>
                      {l.name}
                    </td>
                    <td data-label="الكود" className="pos-cell-sku">
                      <code style={{ fontSize: 12 }}>{l.sku}</code>
                    </td>
                    <td data-label="الكمية" style={{ width: 110 }}>
                      <input
                        data-pos-qty={l.line_id}
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="any"
                        value={l.qtyText ?? (l.quantity > 0 ? l.quantity : "")}
                        placeholder={String(availableQty(l.product_id))}
                        title={`المتاح في المخزن: ${availableQty(l.product_id)}`}
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const n = parseFloat(raw);
                          updateCartLine(l.line_id, { qtyText: raw, quantity: n > 0 ? n : 0 });
                        }}
                        onBlur={() => {
                          // الخانة الفاضية تفضل فاضية (والـ placeholder يعرض المتاح)، والقيمة العشرية تتحفظ زي ما هي
                          setCart((prev) =>
                            prev.map((x) => {
                              if (x.line_id !== l.line_id) return x;
                              const { qtyText, ...rest } = x;
                              return rest;
                            })
                          );
                        }}
                      />
                    </td>
                    <td data-label="السعر" style={{ width: 120 }}>
                      <input
                        type="number"
                        min="0"
                        disabled={!canEditPrice}
                        value={l.unit_price}
                        onChange={(e) => updateCartLine(l.line_id, { unit_price: +e.target.value || 0 })}
                      />
                    </td>
                    <td data-label="خصم %" style={{ width: 100 }}>
                      <input
                        data-pos-disc={l.line_id}
                        type="number"
                        min="0"
                        max="100"
                        disabled={!canEditPrice}
                        value={l.discount_percent}
                        onChange={(e) =>
                          updateCartLine(l.line_id, { discount_percent: +e.target.value || 0 })
                        }
                      />
                    </td>
                    <td data-label="الإجمالي" className="pos-cell-total" style={{ fontWeight: 600 }}>
                      {fc(lineTotal(l))}
                    </td>
                    <td className="pos-cell-remove">
                      <button className="btn btn-danger btn-sm" onClick={() => removeCartLine(l.line_id)}>
                        ✕
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {cart.length === 0 && (
              <div className="empty-state">
                <div className="icon">🛒</div>
                <p>السلة فاضية — امسح باركود أو دوّر على منتج</p>
              </div>
            )}
          </div>
        </div>

        <div className="card pos-summary-card">
          <div className="card-header">
            <span className="card-title">ملخص البيع</span>
            {cart.length > 0 && (
              <button className="btn btn-secondary btn-sm" onClick={clearCart}>
                تفريغ السلة
              </button>
            )}
          </div>
          <div className="card-body">
            <div className="pos-total-box">
              <div className="totals-row pos-items-row">
                <span>عدد الأصناف</span>
                <span className="num">{countProducts(cart)}</span>
              </div>
              <div className="totals-row total">
                <span>الإجمالي</span>
                <span className="pos-total-amount">{fc(cartTotal)}</span>
              </div>
            </div>
            <button
              className="btn btn-primary btn-lg btn-block pos-pay-btn"
              disabled={cart.length === 0}
              onClick={openPayModal}
            >
              💳 الدفع وإتمام البيع
            </button>
          </div>
        </div>
      </div>

      {showPay && (
        <div className="modal-overlay">
          <div className="modal pos-modal">
            <div className="modal-header">
              <span className="modal-title">الدفع وإتمام البيع</span>
              <button className="close-btn" onClick={() => setShowPay(false)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>العميل</label>
                <PartyPicker
                  parties={data.clients}
                  value={clientId}
                  onSelect={setClientId}
                  placeholder="دوّر على عميل أو سيب العميل النقدي الافتراضي..."
                />
              </div>
              <div className="totals-box pos-pay-total" style={{ marginBottom: 14 }}>
                <div className="totals-row total">
                  <span>الإجمالي المطلوب</span>
                  <span className="pos-total-amount">{fc(cartTotal)}</span>
                </div>
              </div>
              <div className="form-row form-row-2">
                <div className="form-group">
                  <label>طريقة الدفع</label>
                  <select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
                    {Object.entries(PAYMENT_METHODS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label>المبلغ المدفوع</label>
                  <input
                    type="number"
                    min="0"
                    value={paidAmount}
                    onChange={(e) => setPaidAmount(e.target.value)}
                  />
                </div>
              </div>
              {payMethod === "cash" && +paidAmount > cartTotal && (
                <div className="pos-change-line">الباقي للعميل (Change): {fc(+paidAmount - cartTotal)}</div>
              )}
              {+paidAmount < cartTotal && (
                <div className="pos-remaining-line">
                  {isWalkInClient(data.clients.find((c) => c.id === clientId))
                    ? "⚠️ العميل النقدي لازم يدفع بالكامل — اختار عميل مسجّل لو البيع آجل أو جزئي"
                    : `متبقي على العميل: ${fc(cartTotal - (+paidAmount || 0))}`}
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowPay(false)}>
                رجوع
              </button>
              <button className="btn btn-primary" disabled={saleBusy} onClick={completeSale}>
                {saleBusy ? "جاري إتمام البيع..." : "✅ إتمام البيع"}
              </button>
            </div>
          </div>
        </div>
      )}

      {receipt && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">تمت عملية البيع ✓</span>
            </div>
            <div className="modal-body">
              <div style={{ textAlign: "center", marginBottom: 14 }}>
                <div style={{ fontSize: 40 }}>✅</div>
                <div style={{ fontWeight: 700, fontSize: 18 }}>فاتورة {receipt.invoice?.invoice_number}</div>
              </div>
              <div className="totals-box">
                <div className="totals-row">
                  <span>الإجمالي</span>
                  <span>{fc(receipt.invoice?.total_amount)}</span>
                </div>
                <div className="totals-row">
                  <span>المدفوع</span>
                  <span>{fc(receipt.invoice?.paid_amount)}</span>
                </div>
                {receipt.change > 0 && (
                  <div className="totals-row total">
                    <span>الباقي للعميل</span>
                    <span style={{ color: "var(--green)" }}>{fc(receipt.change)}</span>
                  </div>
                )}
              </div>
            </div>
            <div className="modal-footer">
              <button
                className="btn btn-secondary"
                onClick={() => printReceipt(receipt.invoice, receipt.printItems, org)}
              >
                🖨️ طباعة إيصال
              </button>
              <button className="btn btn-primary" onClick={startNewSale}>
                بيعة جديدة
              </button>
            </div>
          </div>
        </div>
      )}

      {showHeld && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">📋 البيعات المعلّقة</span>
              <button className="close-btn" onClick={() => setShowHeld(false)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              {heldSales.length === 0 && (
                <div className="empty-state">
                  <div className="icon">📋</div>
                  <p>مفيش بيعات معلّقة دلوقتي</p>
                </div>
              )}
              {heldSales.map((h) => {
                const total = (h.cart || []).reduce(
                  (s, l) => s + l.quantity * l.unit_price * (1 - (l.discount_percent || 0) / 100),
                  0
                );
                return (
                  <div
                    key={h.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "10px 4px",
                      borderBottom: "1px solid var(--border)",
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>
                        {countProducts(h.cart)} صنف — {fc(total)}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--text3)" }}>{fd(h.created_at)}</div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button className="btn btn-primary btn-sm" onClick={() => resumeHeldSale(h)}>
                        استرجاع
                      </button>
                      <button className="btn btn-danger btn-sm" onClick={() => deleteHeldSale(h)}>
                        حذف
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowHeld(false)}>
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {showReturn && (
        <div className="modal-overlay">
          <div className="modal">
            <div className="modal-header">
              <span className="modal-title">↩️ مرتجع فاتورة</span>
              <button className="close-btn" onClick={() => setShowReturn(false)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              {!returnInvoice ? (
                <div className="form-group" style={{ position: "relative" }}>
                  <label>رقم الفاتورة أو اسم/كود منتج</label>
                  <input
                    autoFocus
                    value={returnInvoiceQuery}
                    onChange={(e) => setReturnInvoiceQuery(e.target.value)}
                    placeholder="رقم الفاتورة (INV-...) أو اسم/كود المنتج"
                  />
                  {matchingInvoices.length > 0 && (
                    <div
                      style={{
                        border: "1px solid var(--border)",
                        borderRadius: 8,
                        marginTop: 4,
                        overflow: "hidden",
                      }}
                    >
                      {matchingInvoices.map(({ inv, matchedProducts }) => {
                        const items = inv.items || [];
                        const fullyReturned =
                          items.length > 0 &&
                          items.every((it) => (it.quantity || 0) - (it.returned_quantity || 0) <= 0);
                        return (
                          <div
                            key={inv.id}
                            onClick={() => selectReturnInvoice(inv)}
                            style={{
                              padding: "8px 12px",
                              cursor: "pointer",
                              borderBottom: "1px solid var(--border)",
                              fontSize: 13,
                            }}
                          >
                            <strong>{inv.invoice_number}</strong> — {fc(inv.total_amount)} —{" "}
                            {fd(inv.invoice_date)}
                            {fullyReturned && (
                              <span style={{ color: "var(--red)", marginRight: 6 }}>(مرتجعة بالكامل)</span>
                            )}
                            {matchedProducts.length > 0 && (
                              <div style={{ fontSize: 12, color: "var(--text3)", marginTop: 2 }}>
                                🛍️ {matchedProducts.join("، ")}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div style={{ fontSize: 13, color: "var(--text3)", marginBottom: 10 }}>
                    فاتورة {returnInvoice.invoice_number} — إجمالي {fc(returnInvoice.total_amount)}
                  </div>
                  <table>
                    <thead>
                      <tr>
                        <th>المنتج</th>
                        <th>الكمية الأصلية</th>
                        <th>اترجع قبل كده</th>
                        <th>المتاح للإرجاع</th>
                        <th>الكمية المرتجعة الآن</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(returnInvoice.items || []).map((item) => {
                        const product = data.products.find((p) => p.id === item.product_id);
                        const remaining = remainingQty(item);
                        return (
                          <tr key={item.id}>
                            <td>{product?.name || "—"}</td>
                            <td>{item.quantity}</td>
                            <td>{item.returned_quantity || 0}</td>
                            <td style={{ fontWeight: 600 }}>{remaining}</td>
                            <td style={{ width: 120 }}>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                max={remaining}
                                disabled={remaining <= 0}
                                value={returnQtys[item.id] || ""}
                                onChange={(e) => setReturnQtys({ ...returnQtys, [item.id]: e.target.value })}
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <div className="form-group" style={{ marginTop: 14 }}>
                    <label>طريقة رد المبلغ (لو العميل دفع أكتر من القيمة بعد المرتجع)</label>
                    {returnIsWalkIn ? (
                      <div style={{ fontSize: 13 }}>💵 رد نقدي من الخزنة (كاش) — إلزامي للعميل النقدي</div>
                    ) : (
                      <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)}>
                        <option value="cash">رد نقدي من الخزنة (كاش)</option>
                        <option value="credit">رصيد دائن على حساب العميل</option>
                      </select>
                    )}
                  </div>
                  <div className="form-group" style={{ marginTop: 14 }}>
                    <label>سبب المرتجع</label>
                    <textarea value={returnReason} onChange={(e) => setReturnReason(e.target.value)} />
                  </div>
                </>
              )}
            </div>
            <div className="modal-footer">
              {returnInvoice && (
                <button className="btn btn-secondary" onClick={() => setReturnInvoice(null)}>
                  رجوع لاختيار فاتورة تانية
                </button>
              )}
              <button className="btn btn-secondary" onClick={() => setShowReturn(false)}>
                إلغاء
              </button>
              {returnInvoice && (
                <button className="btn btn-primary" disabled={returnBusy} onClick={submitReturn}>
                  {returnBusy ? "جاري التسجيل..." : "✅ تأكيد المرتجع"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
