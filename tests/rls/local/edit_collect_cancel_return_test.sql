-- اختبار 20261219000000: تحصيل فرق التعديل + إلغاء المرتجع. يُشغَّل بعد باقي الاختبارات على نفس القاعدة.
\set ON_ERROR_STOP on
create or replace function public.t_eq(p_name text, p_got anyelement, p_want anyelement) returns void
language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL %: expected %, got %', p_name, p_want, p_got; end if;
  raise notice 'PASS %', p_name;
end $$;
create or replace function public.t_fails(p_name text, p_sql text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'PASS % (%)', p_name, sqlerrm; return; end;
  raise exception 'FAIL %: expected an error', p_name;
end $$;

insert into organizations(id,name) values ('30000000-0000-0000-0000-000000000000','D');
insert into auth.users values ('30000000-0000-0000-0000-000000000001','o@d'),('30000000-0000-0000-0000-000000000002','s@d');
insert into profiles(id,org_id,full_name,email,role) values
 ('30000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000000','o','o@d','owner'),
 ('30000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000000','s','s@d','sales');
insert into clients(id,org_id,name) values
 ('30000000-0000-0000-0000-00000000000c','30000000-0000-0000-0000-000000000000','عميل'),
 ('30000000-0000-0000-0000-00000000000d','30000000-0000-0000-0000-000000000000','عميل نقدي');
insert into products(id,org_id,sku,name) values ('30000000-0000-0000-0000-0000000000a1','30000000-0000-0000-0000-000000000000','Q','Q');
insert into stock_levels(org_id,product_id,quantity) values ('30000000-0000-0000-0000-000000000000','30000000-0000-0000-0000-0000000000a1',100);
create or replace function public.t_stock3() returns numeric language sql as
  $$ select quantity from stock_levels where product_id = '30000000-0000-0000-0000-0000000000a1' $$;
create or replace function public.t_inv3(p uuid, col text) returns text language plpgsql as
  $$ declare v text; begin execute format('select %I::text from invoices where id=$1', col) into v using p; return v; end $$;

set role authenticated;
set test.uid = '30000000-0000-0000-0000-000000000001';

-- ── عميل نقدي: بيع 10×100 مدفوع بالكامل ثم رفع الكمية لـ 11 ──
select create_invoice_with_effects('30000000-0000-0000-0000-0000000000d1','sale','30000000-0000-0000-0000-00000000000d',null,
  current_date,null,0,0,'','[{"id":"30000000-0000-0000-0000-0000000000e1","product_id":"30000000-0000-0000-0000-0000000000a1","quantity":10,"unit_price":100}]',
  '{"amount":1000,"method":"cash"}');
select t_fails('walk-in: increase without collecting is rejected', $q$
  select update_invoice_with_effects('30000000-0000-0000-0000-0000000000d1','30000000-0000-0000-0000-00000000000d',null,current_date,null,0,0,'',
  '[{"id":"30000000-0000-0000-0000-0000000000e1","product_id":"30000000-0000-0000-0000-0000000000a1","quantity":11,"unit_price":100}]', null) $q$);
select t_eq('walk-in: rejected edit changed nothing', t_inv3('30000000-0000-0000-0000-0000000000d1','total_amount')::numeric, 1000::numeric);
select update_invoice_with_effects('30000000-0000-0000-0000-0000000000d1','30000000-0000-0000-0000-00000000000d',null,current_date,null,0,0,'',
  '[{"id":"30000000-0000-0000-0000-0000000000e1","product_id":"30000000-0000-0000-0000-0000000000a1","quantity":11,"unit_price":100}]', null, 100, 'cash');
select t_eq('walk-in: collected → total', t_inv3('30000000-0000-0000-0000-0000000000d1','total_amount')::numeric, 1100::numeric);
select t_eq('walk-in: collected → paid', t_inv3('30000000-0000-0000-0000-0000000000d1','paid_amount')::numeric, 1100::numeric);
select t_eq('walk-in: collected → status', t_inv3('30000000-0000-0000-0000-0000000000d1','status'), 'paid');
select t_eq('walk-in: payments sum = paid', (select sum(amount) from payments where invoice_id='30000000-0000-0000-0000-0000000000d1'), 1100::numeric);
select t_eq('walk-in: stock', t_stock3(), 89::numeric);
select t_fails('bad collect method rejected', $q$
  select update_invoice_with_effects('30000000-0000-0000-0000-0000000000d1','30000000-0000-0000-0000-00000000000d',null,current_date,null,0,0,'',
  '[{"id":"30000000-0000-0000-0000-0000000000e1","product_id":"30000000-0000-0000-0000-0000000000a1","quantity":12,"unit_price":100}]', null, 100, 'bitcoin') $q$);

-- ── مرتجع ثم إلغاؤه (عميل مسجّل، خصم 10% وضريبة 14%، مدفوع جزئي) ──
select create_invoice_with_effects('30000000-0000-0000-0000-0000000000d2','sale','30000000-0000-0000-0000-00000000000c',null,
  current_date,null,100,14,'','[{"id":"30000000-0000-0000-0000-0000000000e2","product_id":"30000000-0000-0000-0000-0000000000a1","quantity":10,"unit_price":100}]',
  '{"amount":500,"method":"cash"}');
create temp table t_before as select subtotal, discount_amount, tax_amount, total_amount, paid_amount from invoices where id='30000000-0000-0000-0000-0000000000d2';
select record_invoice_return('30000000-0000-0000-0000-0000000000f2','30000000-0000-0000-0000-0000000000d2',
  '[{"invoice_item_id":"30000000-0000-0000-0000-0000000000e2","quantity":4}]','test','credit');
select t_eq('return: stock +4', t_stock3(), 83::numeric);
select t_fails('non-admin cannot cancel return', $q$ set local test.uid = '30000000-0000-0000-0000-000000000002'; select cancel_invoice_return('30000000-0000-0000-0000-0000000000f2') $q$);
set test.uid = '30000000-0000-0000-0000-000000000001';
select cancel_invoice_return('30000000-0000-0000-0000-0000000000f2');
select t_eq('cancel: stock restored', t_stock3(), 79::numeric);
select t_eq('cancel: subtotal restored', t_inv3('30000000-0000-0000-0000-0000000000d2','subtotal')::numeric, (select subtotal from t_before));
select t_eq('cancel: discount restored', t_inv3('30000000-0000-0000-0000-0000000000d2','discount_amount')::numeric, (select discount_amount from t_before));
select t_eq('cancel: total restored', t_inv3('30000000-0000-0000-0000-0000000000d2','total_amount')::numeric, (select total_amount from t_before));
select t_eq('cancel: tax restored', t_inv3('30000000-0000-0000-0000-0000000000d2','tax_amount')::numeric, (select tax_amount from t_before));
select t_eq('cancel: paid untouched', t_inv3('30000000-0000-0000-0000-0000000000d2','paid_amount')::numeric, (select paid_amount from t_before));
select t_eq('cancel: returned_quantity reset', (select returned_quantity from invoice_items where id='30000000-0000-0000-0000-0000000000e2'), 0::numeric);
select t_eq('cancel: return row removed', (select count(*)::int from invoice_returns where id='30000000-0000-0000-0000-0000000000f2'), 0);
select t_eq('cancel: idempotent', cancel_invoice_return('30000000-0000-0000-0000-0000000000f2')->>'status', 'already_cancelled');
select t_eq('cancel: logged', (select count(*)::int from activity_log where table_name='invoice_returns' and action='delete'), 1);
-- بعد الإلغاء يمكن تسجيل مرتجع جديد بكمية مختلفة ثم تعديل الفاتورة بعد إلغائه
select record_invoice_return('30000000-0000-0000-0000-0000000000f3','30000000-0000-0000-0000-0000000000d2',
  '[{"invoice_item_id":"30000000-0000-0000-0000-0000000000e2","quantity":2}]','again','credit');
select t_eq('re-return after cancel: stock', t_stock3(), 81::numeric);
select cancel_invoice_return('30000000-0000-0000-0000-0000000000f3');
select update_invoice_with_effects('30000000-0000-0000-0000-0000000000d2','30000000-0000-0000-0000-00000000000c',null,current_date,null,100,14,'',
  '[{"id":"30000000-0000-0000-0000-0000000000e2","product_id":"30000000-0000-0000-0000-0000000000a1","quantity":9,"unit_price":100}]', null);
select t_eq('invoice editable again after cancelling return', t_inv3('30000000-0000-0000-0000-0000000000d2','subtotal')::numeric, 900::numeric);

-- ── مرتجع كامل مع رد نقدي: الإلغاء يترك سند الرد كما هو ويظهر المتبقي مستحقًا ──
reset role;
insert into cash_sessions(org_id, opened_by, opening_balance, status) values ('30000000-0000-0000-0000-000000000000','30000000-0000-0000-0000-000000000001',0,'open');
set role authenticated; set test.uid = '30000000-0000-0000-0000-000000000001';
select create_invoice_with_effects('30000000-0000-0000-0000-0000000000d4','sale','30000000-0000-0000-0000-00000000000d',null,
  current_date,null,0,0,'','[{"id":"30000000-0000-0000-0000-0000000000e4","product_id":"30000000-0000-0000-0000-0000000000a1","quantity":5,"unit_price":100}]',
  '{"amount":500,"method":"cash"}');
select record_invoice_return('30000000-0000-0000-0000-0000000000f4','30000000-0000-0000-0000-0000000000d4',
  '[{"invoice_item_id":"30000000-0000-0000-0000-0000000000e4","quantity":5}]','full','cash');
select t_eq('full return: total 0', t_inv3('30000000-0000-0000-0000-0000000000d4','total_amount')::numeric, 0::numeric);
select t_eq('cancel full return: outstanding refund reported', (cancel_invoice_return('30000000-0000-0000-0000-0000000000f4')->>'cash_refund_outstanding')::numeric, 500::numeric);
select t_eq('cancel full return: total restored', t_inv3('30000000-0000-0000-0000-0000000000d4','total_amount')::numeric, 500::numeric);
select t_eq('cancel full return: refund voucher kept', (select count(*)::int from cash_vouchers where notes like '%f4'), 1);
select t_eq('cancel full return: paid left as is (remaining due)', t_inv3('30000000-0000-0000-0000-0000000000d4','paid_amount')::numeric, 0::numeric);
