-- تقرير مطابقة الخزنة (قراءة فقط — لا يعدّل أي بيانات). شغّله في SQL Editor.
-- 1) جلسات افتتاحيها لا يطابق الختامي الفعلي للجلسة السابقة
select s.id, s.opened_at, s.opening_balance, p.actual_closing_balance as prev_actual_closing,
       s.opening_balance - p.actual_closing_balance as gap
  from cash_sessions s
  join lateral (select actual_closing_balance from cash_sessions x
                 where x.org_id = s.org_id and x.status = 'closed' and x.closed_at <= s.opened_at
                 order by x.closed_at desc limit 1) p on true
 where abs(s.opening_balance - p.actual_closing_balance) >= 0.01;

-- 2) جلسات مقفولة المتوقع المخزّن فيها يختلف عن إعادة الحساب
select s.id, s.closed_at, s.expected_closing_balance,
       (get_cash_session_summary(s.id)->>'expected_balance')::numeric as recomputed
  from cash_sessions s
 where s.status = 'closed'
   and abs(s.expected_closing_balance - (get_cash_session_summary(s.id)->>'expected_balance')::numeric) >= 0.01;
-- ملحوظة: تتطلب جلسة مصادَقة (get_my_org_id)؛ نتائجها قد تختلف عن المخزّن للجلسات التي كانت فيها فجوات قبل هذه المراجعة.

-- 3) فواتير paid_amount فيها لا يساوي مجموع دفعاتها
select i.id, i.invoice_number, i.paid_amount, coalesce(sum(p.amount), 0) as payments_sum
  from invoices i left join payments p on p.invoice_id = i.id
 where i.status <> 'cancelled'
 group by i.id, i.invoice_number, i.paid_amount
having abs(i.paid_amount - coalesce(sum(p.amount), 0)) >= 0.01;

-- 4) دفعات مشتبه في تكرارها (نفس الفاتورة/المبلغ/الطريقة/التاريخ خلال دقيقة)
select a.id, b.id as dup_id, a.invoice_id, a.amount, a.method, a.created_at, b.created_at as dup_created_at
  from payments a join payments b
    on a.org_id = b.org_id and a.id < b.id and a.invoice_id is not distinct from b.invoice_id
   and a.amount = b.amount and a.method = b.method
   and abs(extract(epoch from (a.created_at - b.created_at))) < 60;
