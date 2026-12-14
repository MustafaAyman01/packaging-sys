-- اختبارات المرتجعات وأوامر التصنيع (20261215000000). تُشغّل بعد permissions_test.sql على نفس القاعدة.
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

insert into organizations(id,name) values ('10000000-0000-0000-0000-000000000000','B');
insert into auth.users values ('10000000-0000-0000-0000-000000000001','o@b');
insert into profiles(id,org_id,full_name,email,role) values ('10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000000','o','o@b','owner');
insert into clients(id,org_id,name) values ('10000000-0000-0000-0000-00000000000c','10000000-0000-0000-0000-000000000000','C');
insert into suppliers(id,org_id,name) values ('10000000-0000-0000-0000-00000000000f','10000000-0000-0000-0000-000000000000','F');
insert into products(id,org_id,sku,name,cost_price) values
 ('10000000-0000-0000-0000-0000000000a1','10000000-0000-0000-0000-000000000000','RAW','raw',10),
 ('10000000-0000-0000-0000-0000000000a2','10000000-0000-0000-0000-000000000000','OUT','out',0);
insert into stock_levels(org_id,product_id,quantity) values ('10000000-0000-0000-0000-000000000000','10000000-0000-0000-0000-0000000000a1',100);
create or replace function public.t_stock(p uuid) returns numeric language sql as
  $$ select coalesce((select quantity from stock_levels where product_id = p), 0) $$;

set role authenticated;
set test.uid = '10000000-0000-0000-0000-000000000001';

-- ── المرتجعات: 10 قطع × 100، خصم 100، ضريبة 14% ──
select create_invoice_with_effects('10000000-0000-0000-0000-0000000000d1','sale','10000000-0000-0000-0000-00000000000c',null,
  current_date,current_date,100,14,'',
  '[{"id":"10000000-0000-0000-0000-0000000000e1","product_id":"10000000-0000-0000-0000-0000000000a1","quantity":10,"unit_price":100}]',
  '{"amount":1026}');
select record_invoice_return('10000000-0000-0000-0000-0000000000f1','10000000-0000-0000-0000-0000000000d1',
  '[{"invoice_item_id":"10000000-0000-0000-0000-0000000000e1","quantity":5}]',null);
select t_eq('half return total', (select total_amount::numeric(12,2) from invoices where id='10000000-0000-0000-0000-0000000000d1'), 513.00::numeric(12,2));
select t_eq('discount prorated', (select discount_amount from invoices where id='10000000-0000-0000-0000-0000000000d1'), 50.00::numeric);
select t_eq('return row stores net', (select total_amount::numeric(12,2) from invoice_returns where id='10000000-0000-0000-0000-0000000000f1'), 513.00::numeric(12,2));
select record_invoice_return('10000000-0000-0000-0000-0000000000f1','10000000-0000-0000-0000-0000000000d1',
  '[{"invoice_item_id":"10000000-0000-0000-0000-0000000000e1","quantity":5}]',null);
select t_eq('same request is idempotent', t_stock('10000000-0000-0000-0000-0000000000a1'), 95::numeric);
select t_fails('cannot return more than remaining', $q$select record_invoice_return(gen_random_uuid(),'10000000-0000-0000-0000-0000000000d1',
  '[{"invoice_item_id":"10000000-0000-0000-0000-0000000000e1","quantity":6}]',null)$q$);
select record_invoice_return(gen_random_uuid(),'10000000-0000-0000-0000-0000000000d1',
  '[{"invoice_item_id":"10000000-0000-0000-0000-0000000000e1","quantity":5}]',null);
select t_eq('full return total is zero', (select total_amount::numeric(12,2) from invoices where id='10000000-0000-0000-0000-0000000000d1'), 0.00::numeric(12,2));
select t_eq('credit equals what was paid', (select sum(amount)::numeric(12,2) from payments where invoice_id is null and party_id='10000000-0000-0000-0000-00000000000c'), 1026.00::numeric(12,2));
select t_eq('stock restored', t_stock('10000000-0000-0000-0000-0000000000a1'), 100::numeric);

-- مرتجع قديم من شاشة الفواتير (حركة مخزون فقط)
select create_invoice_with_effects('10000000-0000-0000-0000-0000000000d2','sale','10000000-0000-0000-0000-00000000000c',null,
  current_date,current_date,0,0,'',
  '[{"id":"10000000-0000-0000-0000-0000000000e2","product_id":"10000000-0000-0000-0000-0000000000a1","quantity":4,"unit_price":10}]',null);
insert into stock_movements(org_id,product_id,movement_type,quantity,reference_type,notes)
select org_id,'10000000-0000-0000-0000-0000000000a1','return_in',3,'return','مرتجع فاتورة '||invoice_number||' — اليوم (raw)'
  from invoices where id='10000000-0000-0000-0000-0000000000d2';
select t_fails('legacy return blocks double return', $q$select record_invoice_return(gen_random_uuid(),'10000000-0000-0000-0000-0000000000d2',
  '[{"invoice_item_id":"10000000-0000-0000-0000-0000000000e2","quantity":2}]',null)$q$);

-- ── التصنيع ──
select create_manufacturing_order('{"id":"10000000-0000-0000-0000-0000000000b1","order_number":"MFG-T-1",
  "material_product_id":"10000000-0000-0000-0000-0000000000a1","material_quantity_used":10,
  "output_product_id":"10000000-0000-0000-0000-0000000000a2","output_quantity":5,
  "contractor_supplier_id":"10000000-0000-0000-0000-00000000000f",
  "expense_items":[{"id":"1","title":"شحن","amount":20,"toContractor":false},{"id":"2","title":"خياطة","amount":30,"toContractor":true}]}', false);
select t_eq('material deducted', t_stock('10000000-0000-0000-0000-0000000000a1'), 86::numeric);
select t_eq('output added', t_stock('10000000-0000-0000-0000-0000000000a2'), 5::numeric);
select t_eq('unit cost', (select cost_price::numeric(12,2) from products where sku='OUT'), 30.00::numeric(12,2));
select t_eq('expense linked', (select count(*) from expenses where manufacturing_order_id='10000000-0000-0000-0000-0000000000b1'), 1::bigint);
select add_manufacturing_expense('10000000-0000-0000-0000-0000000000b1','{"id":"3","title":"كي","amount":10,"toContractor":true}');
select add_manufacturing_expense('10000000-0000-0000-0000-0000000000b1','{"id":"3","title":"كي","amount":10,"toContractor":true}');
select t_eq('contractor bill added once', (select total_amount from invoices where invoice_number='MFG-MFG-T-1'), 40::numeric);
insert into expenses(org_id,title,amount,category) values ('10000000-0000-0000-0000-000000000000','إيجار',500,'أخرى');
select delete_manufacturing_order('10000000-0000-0000-0000-0000000000b1', false);
select t_eq('material restored', t_stock('10000000-0000-0000-0000-0000000000a1'), 96::numeric);
select t_eq('output removed', t_stock('10000000-0000-0000-0000-0000000000a2'), 0::numeric);
select t_eq('only unrelated expense left', (select string_agg(title, ',') from expenses where org_id='10000000-0000-0000-0000-000000000000'), 'إيجار'::text);
select t_eq('contractor bill removed', (select count(*) from invoices where invoice_number like 'MFG-%' and org_id='10000000-0000-0000-0000-000000000000'), 0::bigint);

-- أمر قديم (بلا حركات وبمصروف غير مربوط) داخل خزنة مقفولة → قيد عكسي
insert into manufacturing_orders(id,org_id,order_number,material_product_id,material_quantity_used,output_product_id,output_quantity,expense_items,costs_externally_recorded)
values ('10000000-0000-0000-0000-0000000000b2','10000000-0000-0000-0000-000000000000','OLD-1','10000000-0000-0000-0000-0000000000a1',1,
  '10000000-0000-0000-0000-0000000000a2',1,'[{"id":"9","title":"نقل","amount":15}]',true);
select open_cash_session(1000, null);
insert into expenses(org_id,title,amount,category) values ('10000000-0000-0000-0000-000000000000','نقل — أمر تصنيع OLD-1',15,'تصنيع');
select close_cash_session((select id from cash_sessions where status='open' and org_id='10000000-0000-0000-0000-000000000000'), 985, null);
select t_fails('shortage needs confirmation', $q$select delete_manufacturing_order('10000000-0000-0000-0000-0000000000b2', false)$q$);
select t_eq('closed cash → reversal', (delete_manufacturing_order('10000000-0000-0000-0000-0000000000b2', true)->>'expenses_reversed')::int, 1);
select t_eq('expense net is zero', (select sum(amount) from expenses where category='تصنيع' and org_id='10000000-0000-0000-0000-000000000000'), 0::numeric);
reset role;
