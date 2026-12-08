-- ============================================================================
-- سكريبت لمرة واحدة: مزامنة products.cost_price مع أحدث فاتورة مشتريات لكل منتج
-- ----------------------------------------------------------------------------
-- * ده مش migration: متحط عمداً برّه supabase/migrations عشان مايتنفذش تلقائي.
--   تشغّله يدوياً من Supabase Dashboard ← SQL Editor.
-- * مبيلمسش invoices ولا invoice_items (التاريخ بيفضل زي ما هو).
-- * المنتجات اللي ملهاش فواتير مشتريات بتفضل بسعرها الحالي.
-- * "معتمدة" = أي فاتورة شراء حالتها مش cancelled.
-- * "الأحدث" = أكبر invoice_date، ولو اتساوت أكبر created_at.
-- * ⚠️ لازم تستبدل ORG_ID_HERE (في كل الأماكن) بـ org_id بتاع مؤسستك قبل التشغيل — بدونه السكريبت مش هيشتغل.
-- * آمن للتكرار: لو اتشغّل تاني مش هيغيّر حاجة (بيحدّث بس المختلف).
--
-- الخطوات:
--   1) شغّل الخطوة 1 (معاينة) وراجع النتيجة.
--   2) شغّل الخطوة 2 (التنفيذ) — بتاخد نسخة احتياطية الأول.
--   3) شغّل الخطوة 3 (تحقق).
--   لو عايز ترجّع: الخطوة 4.
-- ============================================================================


-- ─── الخطوة 1: معاينة (قراءة فقط، مفيش أي تعديل) ───────────────────────────
with latest as (
  select distinct on (ii.product_id)
         ii.product_id,
         ii.unit_price  as new_cost,
         i.invoice_number,
         i.invoice_date
  from public.invoice_items ii
  join public.invoices i on i.id = ii.invoice_id
  where i.org_id = 'ORG_ID_HERE'::uuid
    and i.type = 'purchase'
    and i.status <> 'cancelled'
  order by ii.product_id, i.invoice_date desc, i.created_at desc, ii.created_at desc
)
select p.sku, p.name,
       p.cost_price   as current_cost,
       l.new_cost,
       l.invoice_number as from_invoice,
       l.invoice_date
from latest l
join public.products p on p.id = l.product_id
where p.cost_price is distinct from l.new_cost
order by p.name;


-- ─── الخطوة 2: التنفيذ (نسخة احتياطية + تحديث في transaction واحدة) ────────
begin;

create table if not exists public.products_cost_price_backup_20261208 as
  select id, cost_price, now() as backed_up_at
  from public.products;

with latest as (
  select distinct on (ii.product_id)
         ii.product_id,
         ii.unit_price as new_cost
  from public.invoice_items ii
  join public.invoices i on i.id = ii.invoice_id
  where i.org_id = 'ORG_ID_HERE'::uuid
    and i.type = 'purchase'
    and i.status <> 'cancelled'
  order by ii.product_id, i.invoice_date desc, i.created_at desc, ii.created_at desc
)
update public.products p
   set cost_price = l.new_cost
  from latest l
 where p.org_id = 'ORG_ID_HERE'::uuid
   and p.id = l.product_id
   and p.cost_price is distinct from l.new_cost;
-- هيطبع "UPDATE n" — n = عدد المنتجات اللي اتغيّرت

commit;


-- ─── الخطوة 3: تحقق ────────────────────────────────────────────────────────
-- (أ) لازم يرجع صفر صفوف = كل المنتجات متطابقة مع آخر فاتورة شراء
with latest as (
  select distinct on (ii.product_id) ii.product_id, ii.unit_price as new_cost
  from public.invoice_items ii
  join public.invoices i on i.id = ii.invoice_id
  where i.org_id = 'ORG_ID_HERE'::uuid and i.type = 'purchase' and i.status <> 'cancelled'
  order by ii.product_id, i.invoice_date desc, i.created_at desc, ii.created_at desc
)
select p.sku, p.name, p.cost_price, l.new_cost
from latest l join public.products p on p.id = l.product_id
where p.cost_price is distinct from l.new_cost;

-- (ب) إجمالي قيمة المخزون بعد التحديث (بيتحسب لحظياً من cost_price × الكمية،
--     فمفيش حاجة تانية محتاجة تتحدث) — قارنه بالقيمة قبل (من النسخة الاحتياطية)
select
  (select sum(sl.quantity * p.cost_price)
     from public.stock_levels sl join public.products p on p.id = sl.product_id) as stock_value_after,
  (select sum(sl.quantity * b.cost_price)
     from public.stock_levels sl join public.products_cost_price_backup_20261208 b on b.id = sl.product_id) as stock_value_before;


-- ─── الخطوة 4 (اختياري): رجوع للأسعار القديمة ─────────────────────────────
-- update public.products p
--    set cost_price = b.cost_price
--   from public.products_cost_price_backup_20261208 b
--  where b.id = p.id;
