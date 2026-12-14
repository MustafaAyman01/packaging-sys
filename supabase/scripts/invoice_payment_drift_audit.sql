-- ============================================================
-- فحص قراءة فقط (لا يغيّر أي بيانات): تطابق المدفوع على الفواتير مع جدول الدفعات
-- شغّله في Supabase SQL Editor قبل/بعد تطبيق 20261216000000. لا يُصلح شيئًا تلقائيًا:
-- الفروق الناتجة عن تعديلات/«تحديد كمدفوعة» قديمة تُراجَع يدويًا.
-- ============================================================

-- 1) فواتير مدفوعها ≠ مجموع دفعاتها المرتبطة (استبعاد الملغاة)
--    ملاحظة: الفواتير التي عليها مرتجع (has_return = true) فرقها متوقع، لأن رصيد المرتجع
--    يُسجَّل كدفعة غير مرتبطة بالفاتورة (invoice_id = null) وينقص paid_amount.
select i.org_id, i.invoice_number, i.type, i.status, i.total_amount, i.paid_amount,
       exists (select 1 from public.invoice_returns r where r.invoice_id = i.id) as has_return,
       coalesce(p.paid, 0) as payments_sum,
       i.paid_amount - coalesce(p.paid, 0) as drift
  from public.invoices i
  left join (select invoice_id, sum(amount) as paid from public.payments where invoice_id is not null group by invoice_id) p
    on p.invoice_id = i.id
 where i.status <> 'cancelled'
   and abs(i.paid_amount - coalesce(p.paid, 0)) > 0.01
 order by abs(i.paid_amount - coalesce(p.paid, 0)) desc;

-- 2) فواتير بيع على «عميل نقدي» عليها متبقي (دين مخفي من المديونيات) — حصّلها من شاشة الفواتير
select i.org_id, i.invoice_number, i.invoice_date, c.name as client, i.total_amount, i.paid_amount,
       i.total_amount - i.paid_amount as remaining
  from public.invoices i
  join public.clients c on c.id = i.client_id
 where i.type = 'sale' and i.status <> 'cancelled'
   and c.name like 'عميل نقدي%'
   and i.total_amount - i.paid_amount > 0.01
 order by i.invoice_date;

-- 3) فواتير حالتها لا تطابق المدفوع (مثل paid بدون سداد كامل أو partial بلا مدفوع)
select i.org_id, i.invoice_number, i.status, i.total_amount, i.paid_amount
  from public.invoices i
 where i.status <> 'cancelled'
   and ((i.status = 'paid' and i.paid_amount < i.total_amount - 0.01)
     or (i.status = 'partial' and (i.paid_amount <= 0 or i.paid_amount >= i.total_amount - 0.01)));
