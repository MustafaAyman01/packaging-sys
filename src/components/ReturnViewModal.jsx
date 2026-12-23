import { fc, fd } from "../utils/format";

export function ReturnViewModal({ entry, partyName, onClose, onPrint, onOpenInvoice, canCancel, onCancel, busy }) {
  const isSale = entry.type === "sale";
  const info = [
    ["التاريخ", fd(entry.date)],
    [isSale ? "العميل" : "المورد", partyName || "—"],
    ["الفاتورة الأصلية", entry.invoice.invoice_number],
  ];
  return (
    <div className="modal-overlay">
      <div className="modal modal-lg">
        <div className="modal-header">
          <span className="modal-title">
            ↩ {isSale ? "مرتجع بيع" : "مرتجع شراء"}: {entry.number}
          </span>
          <button className="close-btn" aria-label="إغلاق" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body">
          <div style={{ display: "flex", flexWrap: "wrap", gap: 24, marginBottom: 16 }}>
            {info.map(([label, value]) => (
              <div key={label}>
                <div style={{ fontSize: 11, color: "var(--text3)", marginBottom: 3 }}>{label}</div>
                <div style={{ fontWeight: 500 }}>{value}</div>
              </div>
            ))}
          </div>
          {entry.reason && <p style={{ marginBottom: 12 }}>السبب: {entry.reason}</p>}
          {String(entry.id).startsWith("legacy:") && (
            <p style={{ marginBottom: 12, color: "var(--text3)", fontSize: 12 }}>
              مرتجع قديم (قبل تحديث المرتجعات) — مش بيتلغي من هنا.
            </p>
          )}
          {entry.lines.length > 0 ? (
            <table>
              <thead>
                <tr>
                  <th>الصنف</th>
                  <th>الكمية المرتجعة</th>
                  <th>سعر الوحدة</th>
                  <th>الإجمالي</th>
                </tr>
              </thead>
              <tbody>
                {entry.lines.map((l, i) => (
                  <tr key={i}>
                    <td>{l.name}</td>
                    <td>{l.quantity}</td>
                    <td>{l.unit_price === null ? "—" : fc(l.unit_price)}</td>
                    <td>{l.total_price === null ? "—" : fc(l.total_price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p style={{ color: "var(--text3)" }}>تفاصيل البنود غير متاحة لهذا المرتجع.</p>
          )}
          <div className="totals-row total" style={{ marginTop: 14 }}>
            <span>قيمة المرتجع{entry.estimated ? " (تقديرية)" : ""}</span>
            <span>{fc(entry.value)}</span>
          </div>
        </div>
        <div className="modal-footer" data-ro-allow>
          <button className="btn btn-secondary" onClick={onClose}>
            إغلاق
          </button>
          <button className="btn btn-secondary" onClick={onOpenInvoice}>
            عرض الفاتورة الأصلية
          </button>
          {canCancel && (
            <button className="btn btn-danger" disabled={busy} onClick={onCancel}>
              إلغاء المرتجع (للتعديل)
            </button>
          )}
          <button className="btn btn-primary" onClick={onPrint}>
            🖨️ طباعة
          </button>
        </div>
      </div>
    </div>
  );
}
