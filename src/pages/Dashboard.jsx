import { useEffect, useState } from "react";
import { StatusBadge } from "../components/StatusBadge";
import { ProductPicker } from "../components/ProductPicker";
import { fc, fd, today } from "../utils/format";
import { TYPE_LABELS } from "../constants/labels";
import { getWalkInClientIds, isWalkInInvoice } from "../utils/walkIn";
import { isReturnRefundVoucher, sumAdvanceDeductions } from "../utils/profit";
import { t } from "../i18n";

// كارت مؤشر أداء بوجهين: الافتراضي مقلوب (عنوان + "اضغط لإظهار الرقم")،
// بالضغط (أو Enter/Space) يقلب ويظهر الرقم والتفاصيل ثواني ثم يرجع لوحده.
// تنسيقه في global.css تحت .kpi-card. عرض فقط بدون أي منطق بيانات.
const KPI_REVEAL_MS = 5000;

function KpiCard({ stat: s, lang }) {
  const [revealed, setRevealed] = useState(false);
  const [paused, setPaused] = useState(false);

  // رجوع تلقائي بعد ثواني؛ بيتوقف لو المستخدم واقف بالماوس/الفوكس على الكارت
  useEffect(() => {
    if (!revealed || paused) return undefined;
    const id = setTimeout(() => setRevealed(false), KPI_REVEAL_MS);
    return () => clearTimeout(id);
  }, [revealed, paused]);

  const toggle = () => setRevealed((r) => !r);
  return (
    <div
      className={"stat-card kpi-card" + (revealed ? " is-flipped" : "")}
      style={{ borderRightColor: s.border || "var(--accent-brass)" }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <button
        type="button"
        className="kpi-face kpi-front"
        onClick={toggle}
        aria-expanded={revealed}
        aria-label={`${s.label}. ${t("cards", "kpi_flip_hint", lang)}`}
        tabIndex={revealed ? -1 : 0}
      >
        <span className="stat-icon" style={{ background: s.bg }} aria-hidden="true">
          {s.icon}
        </span>
        <span className="stat-label">{s.label}</span>
        <span className="kpi-hint">{t("cards", "kpi_flip_hint", lang)}</span>
        <span className="kpi-flip-mark" aria-hidden="true">
          ↻
        </span>
      </button>
      <div className="kpi-face kpi-back" aria-live="polite">
        <button
          type="button"
          className="kpi-back-main"
          onClick={toggle}
          aria-expanded={revealed}
          tabIndex={revealed ? 0 : -1}
        >
          <span className="stat-label">{s.label}</span>
          <span className="stat-value" title={s.value}>
            {s.value}
          </span>
          <span className="kpi-back-sub">{s.sub}</span>
        </button>
        {s.onClick && (
          <button type="button" className="kpi-open" onClick={s.onClick} tabIndex={revealed ? 0 : -1}>
            {t("cards", "kpi_open_page", lang)}
          </button>
        )}
      </div>
    </div>
  );
}

export function Dashboard({ data, setPage, getStockQty, lang, features }) {
  // لو شاشة التصنيع مقفولة للمنشأة (feature_flags.manufacturing = false) منعرضش اختصاراتها
  const showMfg = features?.manufacturing !== false;
  const [lookupId, setLookupId] = useState("");

  const salesInvs = data.invoices.filter((i) => i.type === "sale" && i.status !== "cancelled");
  const totalSales = salesInvs.reduce((s, i) => s + i.total_amount, 0);
  const totalReceived = salesInvs.reduce((s, i) => s + i.paid_amount, 0);
  // مديونيات العملاء: بنستبعد فواتير العميل السريع النقدي (مبيعات كاش مش آجل)
  const walkInIds = getWalkInClientIds(data);
  const totalReceivable = salesInvs
    .filter((i) => !isWalkInInvoice(i, walkInIds))
    .reduce((s, i) => s + (i.total_amount - i.paid_amount), 0);

  const purchaseInvs = data.invoices.filter((i) => i.type === "purchase" && i.status !== "cancelled");
  const totalPurchases = purchaseInvs.reduce((s, i) => s + i.total_amount, 0);
  const totalPurchasePaid = purchaseInvs.reduce((s, i) => s + i.paid_amount, 0);
  const totalPayable = totalPurchases - totalPurchasePaid;

  const totalExpenses = data.expenses.reduce((s, e) => s + e.amount, 0);
  const totalSalariesPaid = data.expenses
    .filter((e) => e.category === "رواتب")
    .reduce((s, e) => s + e.amount, 0);

  // مصاريف التصنيع (مغسلة، قص، خياطة...) بتزوّد تكلفة المنتج النهائي بس محتاجة
  // تتخصم برضو من صافي الربح فعليًا لأنها مصروف نقدي حقيقي، مش مجرد رقم تقييم مخزون.
  // ملحوظة: بنجمع expenses_total بس مش material_cost_total، لأن تكلفة الخامة
  // نفسها اتخصمت أصلاً مرة واحدة ضمن "إجمالي المشتريات" وقت شرائها.
  // ولو الأمر تكاليفه اتسجلت فعلاً من خلال فاتورة مشتريات و/أو مصروفات عادية
  // (costs_externally_recorded)، بقى المبلغ ده بيتخصم أصلاً من خلال "إجمالي
  // المشتريات" و/أو "إجمالي المصروفات"، فمنجمعوش هنا تاني عشان منضاعفش نفس التكلفة.
  const mfgOrders = data.manufacturing_orders || [];
  const totalManufacturingCosts = mfgOrders
    .filter((o) => !o.costs_externally_recorded && !o.contractor_invoice_id)
    .reduce((s, o) => s + (o.expenses_total || 0), 0);

  // بنحسب سندات القبض والصرف كمان عشان صافي الربح هنا يتفق مع نفس المعادلة
  // المستخدمة في صفحة التقارير (كانا بيختلفوا، وده كان بيدي رقمين مختلفين لنفس الشيء)
  const profitVouchers = (data.cash_vouchers || []).filter((v) => !isReturnRefundVoucher(v));
  const totalVoucherReceipts = profitVouchers
    .filter((v) => v.type === "receipt")
    .reduce((s, v) => s + v.amount, 0);
  const totalVoucherPayments = profitVouchers
    .filter((v) => v.type === "payment")
    .reduce((s, v) => s + v.amount, 0);
  const totalSalaryAdvDeductions = sumAdvanceDeductions(data.salary_payments);
  const netProfit =
    totalSales -
    totalPurchases -
    totalExpenses -
    totalSalaryAdvDeductions -
    totalManufacturingCosts +
    totalVoucherReceipts -
    totalVoucherPayments;

  const activeProducts = data.products.filter((p) => p.is_active);
  const lowStock = activeProducts.filter((p) => getStockQty(p.id) < p.min_stock_level);

  // ── فواتير مستحقة قريبًا (خلال 7 أيام) أو متأخرة بالفعل ─────────────────
  const DUE_SOON_DAYS = 7;
  const todayStr = today();
  const dueSoonLimit = new Date();
  dueSoonLimit.setDate(dueSoonLimit.getDate() + DUE_SOON_DAYS);
  const dueSoonLimitStr = dueSoonLimit.toISOString().slice(0, 10);
  const dueInvoices = data.invoices
    .filter(
      (i) =>
        i.status !== "cancelled" &&
        i.status !== "paid" &&
        i.total_amount - i.paid_amount > 0.01 &&
        i.due_date &&
        i.due_date <= dueSoonLimitStr
    )
    .map((i) => ({
      ...i,
      remaining: i.total_amount - i.paid_amount,
      partyName:
        i.type === "sale"
          ? data.clients.find((c) => c.id === i.client_id)?.name || "—"
          : data.suppliers.find((s) => s.id === i.supplier_id)?.name || "—",
      isOverdue: i.due_date < todayStr,
    }))
    .sort((a, b) => a.due_date.localeCompare(b.due_date));
  const dueReceivables = dueInvoices.filter((i) => i.type === "sale" && !isWalkInInvoice(i, walkInIds));
  const duePayables = dueInvoices.filter((i) => i.type === "purchase");

  const thisMonth = today().slice(0, 7);
  const mfgThisMonth = mfgOrders.filter((o) => (o.order_date || "").startsWith(thisMonth));

  const recentInvs = [...data.invoices]
    .sort((a, b) => b.invoice_date.localeCompare(a.invoice_date))
    .slice(0, 6);

  // أكثر المنتجات احتياجًا لإعادة الطلب (الأقل توفرًا نسبةً لحدها الأدنى) — بدل عرض كل المنتجات
  const stockOverview = [...activeProducts]
    .map((p) => ({
      ...p,
      qty: getStockQty(p.id),
      ratio: getStockQty(p.id) / (p.min_stock_level > 0 ? p.min_stock_level : 1),
    }))
    .sort((a, b) => a.ratio - b.ratio)
    .slice(0, 8);

  const lookupProduct = data.products.find((p) => p.id === lookupId);
  const lookupUnit = lookupProduct ? data.units.find((u) => u.id === lookupProduct.unit_id) : null;
  const lookupCategory = lookupProduct
    ? data.categories.find((c) => c.id === lookupProduct.category_id)
    : null;
  const lookupQty = lookupProduct ? getStockQty(lookupProduct.id) : 0;
  const lookupLow = lookupProduct ? lookupQty < lookupProduct.min_stock_level : false;

  const stats = [
    {
      label: t("cards", "total_sales", lang),
      value: fc(totalSales),
      sub: `${salesInvs.length} ${t("cards", "invoice_word", lang)}`,
      icon: "📈",
      bg: "var(--green-bg)",
      border: "var(--green)",
      onClick: () => setPage("invoices"),
    },
    {
      label: t("cards", "collected", lang),
      value: fc(totalReceived),
      sub: t("cards", "cash_transfer", lang),
      icon: "💵",
      bg: "var(--green-bg)",
      border: "var(--green)",
      onClick: () => setPage("payments"),
    },
    {
      label: t("cards", "receivable", lang),
      value: fc(totalReceivable),
      sub: t("cards", "from_clients", lang),
      icon: "⏳",
      bg: "var(--amber-bg)",
      border: "var(--amber)",
      onClick: () => setPage("payments"),
    },
    {
      label: t("cards", "payable", lang),
      value: fc(totalPayable),
      sub: t("cards", "unpaid_purchases", lang),
      icon: "📤",
      bg: "var(--amber-bg)",
      border: "var(--amber)",
      onClick: () => setPage("payments"),
    },
    {
      label: t("cards", "total_purchases", lang),
      value: fc(totalPurchases),
      sub: `${purchaseInvs.length} ${t("cards", "invoice_word", lang)}`,
      icon: "🛒",
      bg: "var(--blue-bg)",
      border: "var(--blue)",
      onClick: () => setPage("invoices"),
    },
    {
      label: t("cards", "total_expenses", lang),
      value: fc(totalExpenses),
      sub: t("cards", "all_expenses", lang),
      icon: "🧾",
      bg: "var(--blue-bg)",
      border: "var(--blue)",
      onClick: () => setPage("expenses"),
    },
    {
      label: t("cards", "salaries_paid", lang),
      value: fc(totalSalariesPaid),
      sub: t("cards", "total_disbursed", lang),
      icon: "🪪",
      bg: "var(--blue-bg)",
      border: "var(--blue)",
      onClick: () => setPage("hr"),
    },
    {
      label: t("cards", "net_profit", lang),
      value: fc(netProfit),
      sub: t("cards", "after_purch_exp", lang),
      icon: "💹",
      bg: netProfit >= 0 ? "var(--green-bg)" : "var(--red-bg)",
      border: netProfit >= 0 ? "var(--green)" : "var(--red)",
    },
    ...(showMfg
      ? [
          {
            label: t("cards", "mfg_this_month", lang),
            value: mfgThisMonth.length + " " + t("cards", "order_word", lang),
            sub: `${mfgOrders.length} ${t("cards", "total_since_start", lang)}`,
            icon: "🏗️",
            bg: "var(--blue-bg)",
            border: "var(--blue)",
            onClick: () => setPage("manufacturing_orders"),
          },
        ]
      : []),
    // كارت المخزون المنخفض بيظهر بس لو فيه صنف واحد على الأقل وصل للحد الأدنى
    ...(lowStock.length > 0
      ? [
          {
            label: t("cards", "low_stock", lang),
            value: lowStock.length + " " + t("cards", "product_word", lang),
            sub: t("cards", "need_reorder", lang),
            icon: "⚠️",
            bg: "var(--amber-bg)",
            border: "var(--amber)",
            onClick: () => setPage("stock"),
          },
        ]
      : []),
  ];

  return (
    <div className="dash-root">
      <div
        className="dash-quick"
        style={{
          display: "flex",
          gap: 10,
          flexWrap: "wrap",
          marginBottom: 20,
        }}
      >
        <button className="btn btn-primary btn-sm" onClick={() => setPage("invoices")}>
          + فاتورة مبيعات
        </button>
        {showMfg && (
          <button className="btn btn-secondary btn-sm" onClick={() => setPage("manufacturing_orders")}>
            + أمر تصنيع
          </button>
        )}
        <button className="btn btn-secondary btn-sm" onClick={() => setPage("stock")}>
          + حركة مخزون
        </button>
        <button className="btn btn-secondary btn-sm" onClick={() => setPage("cash_vouchers")}>
          + سند قبض/صرف
        </button>
      </div>

      <div className="stat-grid">
        {stats.map((s, i) => (
          <KpiCard key={i} stat={s} lang={lang} />
        ))}
      </div>

      {lowStock.length > 0 && (
        <div
          className="alert alert-warning dash-alert"
          style={{
            marginBottom: 20,
          }}
        >
          ⚠️ <strong>{lowStock.length} منتجات وصلت للحد الأدنى:</strong>{" "}
          {lowStock.map((p) => p.name).join("، ")}
        </div>
      )}

      {(dueReceivables.length > 0 || duePayables.length > 0) && (
        <div
          className="card dash-due"
          style={{
            marginBottom: 20,
          }}
        >
          <div className="card-header">
            <span className="card-title">🔔 فواتير مستحقة قريبًا (خلال {DUE_SOON_DAYS} أيام) أو متأخرة</span>
          </div>
          <div className="card-body">
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                gap: 22,
              }}
            >
              <div>
                <div
                  style={{
                    fontWeight: 700,
                    marginBottom: 10,
                    fontSize: 13.5,
                  }}
                >
                  💰 مستحق من عملاء ({dueReceivables.length})
                </div>
                {dueReceivables.length === 0 ? (
                  <div
                    style={{
                      fontSize: 13,
                      color: "var(--text3)",
                    }}
                  >
                    لا يوجد
                  </div>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    {dueReceivables.slice(0, 8).map((i) => (
                      <div
                        key={i.id}
                        onClick={() => setPage && setPage("invoices")}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 10,
                          padding: "9px 12px",
                          borderRadius: "var(--radius-sm)",
                          background: i.isOverdue ? "var(--red-bg)" : "var(--surface2)",
                          cursor: "pointer",
                        }}
                      >
                        <div>
                          <div
                            style={{
                              fontWeight: 600,
                              fontSize: 13.5,
                            }}
                          >
                            {i.partyName}
                          </div>
                          <div
                            style={{
                              fontSize: 11.5,
                              color: i.isOverdue ? "var(--red)" : "var(--text3)",
                            }}
                          >
                            {i.invoice_number} — {i.isOverdue ? "⚠️ متأخرة، الاستحقاق كان" : "الاستحقاق"}{" "}
                            {fd(i.due_date)}
                          </div>
                        </div>
                        <div
                          style={{
                            fontWeight: 700,
                            whiteSpace: "nowrap",
                            color: i.isOverdue ? "var(--red-text)" : "var(--amber-text)",
                          }}
                        >
                          {fc(i.remaining)}
                        </div>
                      </div>
                    ))}
                    {dueReceivables.length > 8 && (
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--text3)",
                          textAlign: "center",
                        }}
                      >
                        +{dueReceivables.length - 8} فاتورة تانية
                      </div>
                    )}
                  </div>
                )}
              </div>
              <div>
                <div
                  style={{
                    fontWeight: 700,
                    marginBottom: 10,
                    fontSize: 13.5,
                  }}
                >
                  📤 مستحق لموردين ({duePayables.length})
                </div>
                {duePayables.length === 0 ? (
                  <div
                    style={{
                      fontSize: 13,
                      color: "var(--text3)",
                    }}
                  >
                    لا يوجد
                  </div>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    {duePayables.slice(0, 8).map((i) => (
                      <div
                        key={i.id}
                        onClick={() => setPage && setPage("invoices")}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: 10,
                          padding: "9px 12px",
                          borderRadius: "var(--radius-sm)",
                          background: i.isOverdue ? "var(--red-bg)" : "var(--surface2)",
                          cursor: "pointer",
                        }}
                      >
                        <div>
                          <div
                            style={{
                              fontWeight: 600,
                              fontSize: 13.5,
                            }}
                          >
                            {i.partyName}
                          </div>
                          <div
                            style={{
                              fontSize: 11.5,
                              color: i.isOverdue ? "var(--red)" : "var(--text3)",
                            }}
                          >
                            {i.invoice_number} — {i.isOverdue ? "⚠️ متأخرة، الاستحقاق كان" : "الاستحقاق"}{" "}
                            {fd(i.due_date)}
                          </div>
                        </div>
                        <div
                          style={{
                            fontWeight: 700,
                            whiteSpace: "nowrap",
                            color: i.isOverdue ? "var(--red-text)" : "var(--amber-text)",
                          }}
                        >
                          {fc(i.remaining)}
                        </div>
                      </div>
                    ))}
                    {duePayables.length > 8 && (
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--text3)",
                          textAlign: "center",
                        }}
                      >
                        +{duePayables.length - 8} فاتورة تانية
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <div
        className="card dash-lookup"
        style={{
          marginBottom: 20,
          overflow: "visible",
        }}
      >
        <div className="card-header">
          <span className="card-title">🔍 استعلام سريع عن سعر ورصيد منتج</span>
        </div>
        <div
          className="card-body"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 20,
          }}
        >
          <div
            style={{
              width: 260,
              flexShrink: 0,
            }}
          >
            <ProductPicker
              lang={lang}
              products={data.products}
              units={data.units}
              value={lookupId}
              onSelect={setLookupId}
              placeholder="اكتب اسم المنتج أو الكود..."
            />
          </div>
          {lookupProduct ? (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                gap: "6px 26px",
              }}
            >
              {[
                ["الفئة", lookupCategory?.name || "—"],
                ["سعر التكلفة", fc(lookupProduct.cost_price)],
                ["سعر البيع", fc(lookupProduct.sale_price), "var(--accent)"],
                [
                  "الرصيد الحالي",
                  `${lookupQty.toLocaleString()} ${lookupUnit?.abbreviation || ""}${lookupLow ? " ⚠️" : ""}`,
                  lookupLow ? "var(--red)" : "var(--green)",
                ],
                [
                  "الحد الأدنى",
                  `${(lookupProduct.min_stock_level || 0).toLocaleString()} ${lookupUnit?.abbreviation || ""}`,
                ],
              ].map(([label, value, color], i) => (
                <div key={i}>
                  <div
                    style={{
                      fontSize: 11,
                      color: "var(--text3)",
                    }}
                  >
                    {label}
                  </div>
                  <div
                    style={{
                      fontWeight: 700,
                      fontSize: 14,
                      color: color || "var(--text)",
                    }}
                  >
                    {value}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <span
              style={{
                fontSize: 13,
                color: "var(--text3)",
              }}
            >
              اختر منتج لعرض سعره ورصيده الحالي
            </span>
          )}
        </div>
      </div>

      <div
        className="dash-latest"
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 20,
        }}
      >
        <div className="card">
          <div className="card-header">
            <span className="card-title">آخر الفواتير</span>
            <button className="btn btn-secondary btn-sm" onClick={() => setPage("invoices")}>
              عرض الكل
            </button>
          </div>
          <table>
            <thead>
              <tr>
                <th>{t("common", "invoice_number", lang)}</th>
                <th>{t("common", "type", lang)}</th>
                <th>{t("common", "date", lang)}</th>
                <th>{t("common", "total", lang)}</th>
                <th>{t("common", "status", lang)}</th>
              </tr>
            </thead>
            <tbody>
              {recentInvs.map((inv) => (
                <tr key={inv.id}>
                  <td
                    style={{
                      fontWeight: 500,
                    }}
                  >
                    {inv.invoice_number}
                  </td>
                  <td>
                    <span className="tag">{TYPE_LABELS[inv.type]}</span>
                  </td>
                  <td>{fd(inv.invoice_date)}</td>
                  <td
                    style={{
                      fontWeight: 500,
                    }}
                  >
                    {fc(inv.total_amount)}
                  </td>
                  <td>
                    <StatusBadge status={inv.status} />
                  </td>
                </tr>
              ))}
              {recentInvs.length === 0 && (
                <tr>
                  <td
                    colSpan={5}
                    style={{
                      textAlign: "center",
                      color: "var(--text3)",
                      padding: 20,
                    }}
                  >
                    لا توجد فواتير بعد
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="card">
          <div className="card-header">
            <span className="card-title">الأقرب لإعادة الطلب</span>
            <button className="btn btn-secondary btn-sm" onClick={() => setPage("stock")}>
              إدارة المخزون
            </button>
          </div>
          <div
            className="card-body"
            style={{
              padding: "12px 20px",
            }}
          >
            {stockOverview.map((p) => {
              const pct = Math.min(100, (p.qty / (p.min_stock_level * 3 || 1)) * 100);
              const low = p.qty < p.min_stock_level;
              return (
                <div
                  key={p.id}
                  style={{
                    marginBottom: 14,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: 5,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 13,
                      }}
                    >
                      {p.name}
                    </span>
                    <span
                      style={{
                        fontSize: 13,
                        fontWeight: 500,
                        color: low ? "var(--red)" : "var(--green)",
                      }}
                    >
                      {p.qty.toLocaleString()} {data.units.find((u) => u.id === p.unit_id)?.abbreviation}
                      {low ? " ⚠️" : ""}
                    </span>
                  </div>
                  <div className="progress-bar">
                    <div
                      className="progress-fill"
                      style={{
                        width: `${pct}%`,
                        background: low ? "var(--red)" : "var(--green)",
                      }}
                    />
                  </div>
                </div>
              );
            })}
            {stockOverview.length === 0 && (
              <div
                style={{
                  textAlign: "center",
                  color: "var(--text3)",
                  padding: 20,
                  fontSize: 13,
                }}
              >
                لا توجد منتجات بعد
              </div>
            )}
            {activeProducts.length > stockOverview.length && (
              <div
                style={{
                  textAlign: "center",
                  fontSize: 12,
                  color: "var(--text3)",
                  marginTop: 4,
                }}
              >
                و {activeProducts.length - stockOverview.length} منتج آخر —{" "}
                <span
                  style={{
                    color: "var(--accent-text)",
                    cursor: "pointer",
                  }}
                  onClick={() => setPage("products")}
                >
                  عرض كل المنتجات
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
