-- اختبارات مسارات الفواتير والدفعات الذرّية (20261216000000). تُشغّل بعد باقي الاختبارات على نفس القاعدة.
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

insert into organizations(id,name) values ('20000000-0000-0000-0000-000000000000','C');
insert into auth.users values
 ('20000000-0000-0000-0000-000000000001','o@c'),('20000000-0000-0000-0000-000000000002','s@c'),('20000000-0000-0000-0000-000000000003','w@c');
insert into profiles(id,org_id,full_name,email,role) values
 ('20000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000000','o','o@c','owner'),
 ('20000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000000','s','s@c','sales'),
 ('20000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000000','w','w@c','warehouse');
insert into clients(id,org_id,name) values
 ('20000000-0000-0000-0000-00000000000c','20000000-0000-0000-0000-000000000000','عميل'),
 ('20000000-0000-0000-0000-00000000000d','20000000-0000-0000-0000-000000000000','عميل نقدي');
insert into suppliers(id,org_id,name) values ('20000000-0000-0000-0000-00000000000f','20000000-0000-0000-0000-000000000000','F');
insert into products(id,org_id,sku,name) values ('20000000-0000-0000-0000-0000000000a1','20000000-0000-0000-0000-000000000000','P','P');
insert into stock_levels(org_id,product_id,quantity) values ('20000000-0000-0000-0000-000000000000','20000000-0000-0000-0000-0000000000a1',100);
create or replace function public.t_stock(p uuid) returns numeric language sql as
  $$ select coalesce((select quantity from stock_levels where product_id = p), 0) $$;
create or replace function public.t_inv(p uuid, col text) returns text language plpgsql as
  $$ declare v text; begin execute format('select %I::text from invoices where id=$1', col) into v using p; return v; end $$;
create or replace function public.t_paysum(p uuid) returns numeric language sql as
  $$ select coalesce(sum(amount),0) from payments where invoice_id = p $$;

set role authenticated;
set test.uid = '20000000-0000-0000-0000-000000000001';

-- ── إنشاء: 10 × 100 بدون ضريبة، دفع 600 نقدًا ──
select create_invoice_with_effects('20000000-0000-0000-0000-0000000000d1','sale','20000000-0000-0000-0000-00000000000c',null,
  current_date,null,0,0,'', '[{"id":"20000000-0000-0000-0000-0000000000e1","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":10,"unit_price":100}]',
  '{"amount":600,"method":"cash"}');
select t_eq('create: partial status', t_inv('20000000-0000-0000-0000-0000000000d1','status'), 'partial');
select t_eq('create: stock deducted', t_stock('20000000-0000-0000-0000-0000000000a1'), 90::numeric);

-- ── تعديل: خفض الكمية إلى 8 ──
select update_invoice_with_effects('20000000-0000-0000-0000-0000000000d1','20000000-0000-0000-0000-00000000000c',null,current_date,null,0,0,'',
  '[{"id":"20000000-0000-0000-0000-0000000000e1","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":8,"unit_price":100}]', null);
select t_eq('edit down: total', t_inv('20000000-0000-0000-0000-0000000000d1','total_amount')::numeric, 800::numeric);
select t_eq('edit down: stock returned', t_stock('20000000-0000-0000-0000-0000000000a1'), 92::numeric);
select t_eq('edit down: paid untouched', t_inv('20000000-0000-0000-0000-0000000000d1','paid_amount')::numeric, 600::numeric);
select t_eq('edit down: movement logged', (select count(*)::int from stock_movements where reference_id='20000000-0000-0000-0000-0000000000d1' and notes like 'تعديل فاتورة%'), 1);

-- ── تعديل: رفع الكمية إلى 12 — لا دفعة جديدة ولا تغيير في المدفوع ──
select update_invoice_with_effects('20000000-0000-0000-0000-0000000000d1','20000000-0000-0000-0000-00000000000c',null,current_date,null,0,0,'',
  '[{"id":"20000000-0000-0000-0000-0000000000e1","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":12,"unit_price":100}]', null);
select t_eq('edit up: stock', t_stock('20000000-0000-0000-0000-0000000000a1'), 88::numeric);
select t_eq('edit up: no phantom payment', t_paysum('20000000-0000-0000-0000-0000000000d1'), 600::numeric);
select t_eq('edit up: paid = payments', t_inv('20000000-0000-0000-0000-0000000000d1','paid_amount')::numeric, 600::numeric);

-- ── تعديل غير مسموح: الإجمالي أقل من المدفوع (ولا يتغير شيء) ──
select t_fails('edit below paid rejected', $q$select update_invoice_with_effects('20000000-0000-0000-0000-0000000000d1','20000000-0000-0000-0000-00000000000c',null,current_date,null,0,0,'',
  '[{"id":"20000000-0000-0000-0000-0000000000e1","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":5,"unit_price":100}]', null)$q$);
select t_eq('rejected edit left stock', t_stock('20000000-0000-0000-0000-0000000000a1'), 88::numeric);
select t_eq('rejected edit left total', t_inv('20000000-0000-0000-0000-0000000000d1','total_amount')::numeric, 1200::numeric);

-- ── «تحديد كمدفوعة بالكامل» = دفعة رسمية بالمتبقي ──
select record_payment(gen_random_uuid(), null, null, 600, current_date, 'cash', '', '',
  '[{"id":"20000000-0000-0000-0000-0000000000b1","invoice_id":"20000000-0000-0000-0000-0000000000d1","amount":600}]');
select t_eq('mark paid: status', t_inv('20000000-0000-0000-0000-0000000000d1','status'), 'paid');
select t_eq('mark paid: matches payments', t_paysum('20000000-0000-0000-0000-0000000000d1'), t_inv('20000000-0000-0000-0000-0000000000d1','paid_amount')::numeric);

-- ── تعديل فاتورة مدفوعة بالكامل (رفع الإجمالي): لا دفعة وهمية، تصير partial ──
select update_invoice_with_effects('20000000-0000-0000-0000-0000000000d1','20000000-0000-0000-0000-00000000000c',null,current_date,null,0,0,'',
  '[{"id":"20000000-0000-0000-0000-0000000000e1","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":13,"unit_price":100}]', null);
select t_eq('paid invoice edit: no phantom payment', t_paysum('20000000-0000-0000-0000-0000000000d1'), 1200::numeric);
select t_eq('paid invoice edit: becomes partial', t_inv('20000000-0000-0000-0000-0000000000d1','status'), 'partial');

-- ── تعارض الإصدارات ──
select t_fails('stale updated_at rejected', $q$select update_invoice_with_effects('20000000-0000-0000-0000-0000000000d1','20000000-0000-0000-0000-00000000000c',null,current_date,null,0,0,'',
  '[{"id":"20000000-0000-0000-0000-0000000000e1","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":13,"unit_price":100}]', '2000-01-01T00:00:00Z')$q$);

-- ── تعديل دفعة ──
create temp table t_p as select id from payments where invoice_id='20000000-0000-0000-0000-0000000000d1' order by amount limit 1;  -- دفعة الـ 600
grant select on t_p to authenticated;
select update_payment_with_effects((select id from t_p), 700, current_date, 'cash', null, null);
select t_eq('payment edit: invoice paid recalculated', t_inv('20000000-0000-0000-0000-0000000000d1','paid_amount')::numeric, 1300::numeric);
select t_eq('payment edit: matches payments', t_paysum('20000000-0000-0000-0000-0000000000d1'), 1300::numeric);
select t_eq('payment edit: status paid', t_inv('20000000-0000-0000-0000-0000000000d1','status'), 'paid');
select t_fails('payment edit over total rejected', $q$select update_payment_with_effects((select id from t_p), 5000, current_date, 'cash', null, null)$q$);
select t_eq('rejected payment edit left invoice', t_inv('20000000-0000-0000-0000-0000000000d1','paid_amount')::numeric, 1300::numeric);
select t_fails('payment edit bad method', $q$select update_payment_with_effects((select id from t_p), 700, current_date, 'bitcoin', null, null)$q$);

-- ── حذف دفعة: owner فقط ──
set test.uid = '20000000-0000-0000-0000-000000000002';
select t_fails('sales cannot edit payment', $q$select update_payment_with_effects((select id from t_p), 650, current_date, 'cash', null, null)$q$);
select t_fails('sales cannot delete payment', $q$select delete_payment_with_effects((select id from t_p))$q$);
set test.uid = '20000000-0000-0000-0000-000000000003';
select t_fails('warehouse cannot edit invoice', $q$select update_invoice_with_effects('20000000-0000-0000-0000-0000000000d1','20000000-0000-0000-0000-00000000000c',null,current_date,null,0,0,'',
  '[{"id":"20000000-0000-0000-0000-0000000000e1","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":13,"unit_price":100}]', null)$q$);
set test.uid = '20000000-0000-0000-0000-000000000001';
select delete_payment_with_effects((select id from t_p));
select t_eq('payment delete: paid recalculated', t_inv('20000000-0000-0000-0000-0000000000d1','paid_amount')::numeric, 600::numeric);
select t_eq('payment delete: matches payments', t_paysum('20000000-0000-0000-0000-0000000000d1'), 600::numeric);
select t_eq('payment delete: status partial', t_inv('20000000-0000-0000-0000-0000000000d1','status'), 'partial');

-- ── جلسة خزنة مقفولة: الدفعة النقدية لا تتعدّل/لا تُحذف والفاتورة لا تتأثر ──
select open_cash_session(1000, null);
select create_invoice_with_effects('20000000-0000-0000-0000-0000000000d2','sale','20000000-0000-0000-0000-00000000000c',null,
  current_date,null,0,0,'', '[{"product_id":"20000000-0000-0000-0000-0000000000a1","quantity":1,"unit_price":100}]','{"amount":100,"method":"cash"}');
select close_cash_session((select id from cash_sessions where status='open' and org_id='20000000-0000-0000-0000-000000000000'), 1100, null);
select t_fails('closed session: payment edit blocked', $q$select update_payment_with_effects((select id from payments where invoice_id='20000000-0000-0000-0000-0000000000d2'), 50, current_date, 'cash', null, null)$q$);
select t_fails('closed session: payment delete blocked', $q$select delete_payment_with_effects((select id from payments where invoice_id='20000000-0000-0000-0000-0000000000d2'))$q$);
select t_eq('closed session: invoice untouched', t_inv('20000000-0000-0000-0000-0000000000d2','paid_amount')::numeric, 100::numeric);
-- غير نقدي في نفس الجلسة المقفولة يتعدّل بحرية
select create_invoice_with_effects('20000000-0000-0000-0000-0000000000d3','sale','20000000-0000-0000-0000-00000000000c',null,
  current_date,null,0,0,'', '[{"product_id":"20000000-0000-0000-0000-0000000000a1","quantity":1,"unit_price":100}]','{"amount":100,"method":"instapay"}');
select update_payment_with_effects((select id from payments where invoice_id='20000000-0000-0000-0000-0000000000d3'), 60, current_date, 'instapay', null, null);
select t_eq('non-cash payment edit ok', t_inv('20000000-0000-0000-0000-0000000000d3','status'), 'partial');

-- ── العميل النقدي: لا بيع جزئي ولا آجل ──
select t_fails('walk-in partial sale rejected', $q$select create_invoice_with_effects('20000000-0000-0000-0000-0000000000d4','sale','20000000-0000-0000-0000-00000000000d',null,
  current_date,null,0,0,'', '[{"product_id":"20000000-0000-0000-0000-0000000000a1","quantity":1,"unit_price":100}]','{"amount":50,"method":"cash"}')$q$);
select t_fails('walk-in credit sale rejected', $q$select create_invoice_with_effects('20000000-0000-0000-0000-0000000000d4','sale','20000000-0000-0000-0000-00000000000d',null,
  current_date,null,0,0,'', '[{"product_id":"20000000-0000-0000-0000-0000000000a1","quantity":1,"unit_price":100}]',null)$q$);
select t_eq('rejected walk-in left no invoice', (select count(*)::int from invoices where id='20000000-0000-0000-0000-0000000000d4'), 0);
select create_invoice_with_effects('20000000-0000-0000-0000-0000000000d5','sale','20000000-0000-0000-0000-00000000000d',null,
  current_date,null,0,0,'', '[{"id":"20000000-0000-0000-0000-0000000000e5","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":1,"unit_price":100}]','{"amount":100,"method":"cash"}');
select t_eq('walk-in full payment ok', t_inv('20000000-0000-0000-0000-0000000000d5','status'), 'paid');
select t_fails('walk-in edit raising total unpaid rejected', $q$select update_invoice_with_effects('20000000-0000-0000-0000-0000000000d5','20000000-0000-0000-0000-00000000000d',null,current_date,null,0,0,'',
  '[{"id":"20000000-0000-0000-0000-0000000000e5","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":2,"unit_price":100}]', null)$q$);

-- ── مشتريات: التعديل يزوّد/ينقص المخزون بالاتجاه الصحيح ──
select create_invoice_with_effects('20000000-0000-0000-0000-0000000000d6','purchase',null,'20000000-0000-0000-0000-00000000000f',
  current_date,null,0,0,'', '[{"id":"20000000-0000-0000-0000-0000000000e6","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":10,"unit_price":50}]',null);
create temp table t_s as select t_stock('20000000-0000-0000-0000-0000000000a1') as q;
grant select on t_s to authenticated;
select update_invoice_with_effects('20000000-0000-0000-0000-0000000000d6',null,'20000000-0000-0000-0000-00000000000f',current_date,null,0,0,'',
  '[{"id":"20000000-0000-0000-0000-0000000000e6","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":6,"unit_price":50}]', null);
select t_eq('purchase edit down reduces stock', t_stock('20000000-0000-0000-0000-0000000000a1'), (select q from t_s) - 4);

-- ── المرتجع بعد التعديل يعمل، والتعديل بعد المرتجع مرفوض ──
select record_invoice_return(gen_random_uuid(),'20000000-0000-0000-0000-0000000000d1',
  '[{"invoice_item_id":"20000000-0000-0000-0000-0000000000e1","quantity":2}]',null);
select t_eq('return after edit: total', t_inv('20000000-0000-0000-0000-0000000000d1','total_amount')::numeric, 1100::numeric);
select t_fails('edit after return rejected', $q$select update_invoice_with_effects('20000000-0000-0000-0000-0000000000d1','20000000-0000-0000-0000-00000000000c',null,current_date,null,0,0,'',
  '[{"id":"20000000-0000-0000-0000-0000000000e1","product_id":"20000000-0000-0000-0000-0000000000a1","quantity":11,"unit_price":100}]', null)$q$);

-- ── الحالة الابتدائية وسجل النشاط (من السيرفر) ──
select create_invoice_with_effects('20000000-0000-0000-0000-0000000000d7','sale','20000000-0000-0000-0000-00000000000c',null,
  current_date,null,0,0,'', '[{"product_id":"20000000-0000-0000-0000-0000000000a1","quantity":1,"unit_price":100}]',null,'confirmed');
select t_eq('unpaid invoice keeps confirmed status', t_inv('20000000-0000-0000-0000-0000000000d7','status'), 'confirmed');
select record_payment(gen_random_uuid(), null, null, 100, current_date, 'cash', '', '',
  '[{"id":"20000000-0000-0000-0000-0000000000b7","invoice_id":"20000000-0000-0000-0000-0000000000d7","amount":100}]');
select t_eq('confirmed becomes paid after payment', t_inv('20000000-0000-0000-0000-0000000000d7','status'), 'paid');
select t_eq('create logged', (select count(*)::int from activity_log where record_id='20000000-0000-0000-0000-0000000000d7' and action='create'), 1);
select t_eq('edit logged', (select count(*)::int from activity_log where record_id='20000000-0000-0000-0000-0000000000d1' and table_name='invoices' and action='update') >= 1, true);
select t_eq('payment edit/delete logged', (select count(*)::int from activity_log where table_name='payments' and action in ('update','delete')) >= 2, true);

-- ── الجاهزية والصلاحيات ──
select t_eq('ready flag', invoice_flows_ready(), true);
reset role;
select t_eq('anon cannot execute update_invoice', has_function_privilege('anon','public.update_invoice_with_effects(uuid,uuid,uuid,date,date,numeric,numeric,text,jsonb,timestamptz)','execute'), false);
select t_eq('anon cannot execute delete_payment', has_function_privilege('anon','public.delete_payment_with_effects(uuid)','execute'), false);
