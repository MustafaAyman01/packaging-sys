// نافذة اختيار مقاس الطباعة للفاتورة: A4 (الفاتورة الكاملة) أو إيصال حراري 80mm.
// عرض فقط — الاستدعاء الفعلي للطباعة بيتم من الصفحة عن طريق onSelect.
export function PrintSizeModal({ invoiceNumber, onSelect, onClose }) {
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal print-size-modal"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span className="modal-title">🖨️ طباعة الفاتورة {invoiceNumber || ""}</span>
          <button className="close-btn" aria-label="إغلاق" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body">
          <p className="print-size-hint">اختار مقاس الورق المناسب لطابعتك:</p>
          <div className="print-size-options">
            <button type="button" className="print-size-option" autoFocus onClick={() => onSelect("a4")}>
              <span className="print-size-icon" aria-hidden="true">
                📄
              </span>
              <span className="print-size-name">فاتورة A4</span>
              <span className="print-size-desc">
                تخطيط كامل: بيانات الطرفين، جدول البنود، الإجماليات والتوقيعات
              </span>
            </button>
            <button type="button" className="print-size-option" onClick={() => onSelect("receipt")}>
              <span className="print-size-icon" aria-hidden="true">
                🧾
              </span>
              <span className="print-size-name">إيصال حراري (80mm)</span>
              <span className="print-size-desc">إيصال مختصر لطابعات الريسيت الحرارية</span>
            </button>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>
            إلغاء
          </button>
        </div>
      </div>
    </div>
  );
}
