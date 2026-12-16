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

-- اختبار طرق الدفع (20261218000000): إنستاباي/فودافون كاش/بطاقة مقبولة، وغير المعتمد مرفوض، والدرج النقدي لا يتضخم.
insert into organizations(id,name) values ('30000000-0000-0000-0000-000000000000','M');
insert into auth.users values ('30000000-0000-0000-0000-000000000001','o@m');
insert into profiles(id,org_id,full_name,email,role) values
 ('30000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000000','o','o@m','owner');
insert into clients(id,org_id,name) values ('30000000-0000-0000-0000-00000000000c','30000000-0000-0000-0000-000000000000','عميل');
insert into products(id,org_id,sku,name) values ('30000000-0000-0000-0000-0000000000a1','30000000-0000-0000-0000-000000000000','PM','PM');
insert into stock_levels(org_id,product_id,quantity) values ('30000000-0000-0000-0000-000000000000','30000000-0000-0000-0000-0000000000a1',100);

create or replace function public.t_sum() returns jsonb language sql as
  $$ select get_cash_session_summary((select id from cash_sessions where status='open' limit 1)) $$;
set role authenticated;
set test.uid = '30000000-0000-0000-0000-000000000001';
select open_cash_session(1000, null);

select create_invoice_with_effects('30000000-0000-0000-0000-0000000000d1','sale','30000000-0000-0000-0000-00000000000c',null,
  current_date,null,0,0,'','[{"product_id":"30000000-0000-0000-0000-0000000000a1","quantity":1,"unit_price":100}]','{"amount":100,"method":"instapay"}');
select create_invoice_with_effects('30000000-0000-0000-0000-0000000000d2','sale','30000000-0000-0000-0000-00000000000c',null,
  current_date,null,0,0,'','[{"product_id":"30000000-0000-0000-0000-0000000000a1","quantity":1,"unit_price":200}]','{"amount":200,"method":"vodafone_cash"}');
select create_invoice_with_effects('30000000-0000-0000-0000-0000000000d3','sale','30000000-0000-0000-0000-00000000000c',null,
  current_date,null,0,0,'','[{"product_id":"30000000-0000-0000-0000-0000000000a1","quantity":1,"unit_price":50}]','{"amount":50,"method":"cash"}');
select t_eq('instapay payment stored', (select count(*)::int from payments where method='instapay'), 1);
select t_eq('vodafone_cash payment stored', (select count(*)::int from payments where method='vodafone_cash'), 1);

select t_fails('unknown method rejected by RPC', $$select record_payment(gen_random_uuid(), null, null, 10, current_date, 'bitcoin', '', '', '[{"id":"30000000-0000-0000-0000-0000000000b9","invoice_id":"30000000-0000-0000-0000-0000000000d3","amount":10}]')$$);

-- الدرج: النقدي فقط، وغير النقدي في non_cash_net
select t_eq('drawer counts cash only', (t_sum()->>'cash_in_payments')::numeric, 50::numeric);
select t_eq('expected = opening + cash only', (t_sum()->>'expected_balance')::numeric, 1050::numeric);
select t_eq('instapay in non_cash_net', (t_sum()->'non_cash_net'->>'instapay')::numeric, 100::numeric);
select t_eq('vodafone in non_cash_net', (t_sum()->'non_cash_net'->>'vodafone_cash')::numeric, 200::numeric);

reset role;
-- القيد نفسه: يقبل المعتمد ويرفض غيره
select t_fails('table constraint rejects unknown', $$insert into payments(id,org_id,amount,payment_date,method) values (gen_random_uuid(),'30000000-0000-0000-0000-000000000000',1,current_date,'bitcoin')$$);
select t_eq('constraint exists', (select count(*)::int from pg_constraint where conname='payments_method_check'), 1);
