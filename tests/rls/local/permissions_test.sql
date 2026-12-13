-- اختبارات الصلاحيات للـ migration 20261214000000. تُشغّل عبر run.sh على قاعدة مؤقتة.
\set ON_ERROR_STOP on
create or replace function public.t_check(p_name text, p_sql text, p_expect text) returns void
language plpgsql as $$
declare n bigint; got text;
begin
  begin
    execute p_sql; get diagnostics n = row_count;
    got := case when n > 0 then 'ok' else 'none' end;
  exception when others then got := 'deny';
    if p_expect <> 'deny' then raise notice '%', sqlerrm; end if;
  end;
  if got <> p_expect then raise exception 'FAIL %: expected %, got %', p_name, p_expect, got; end if;
  raise notice 'PASS %', p_name;
end $$;

insert into organizations(id,name) values ('00000000-0000-0000-0000-0000000000a1','A');
insert into auth.users select ('00000000-0000-0000-0000-00000000000'||i)::uuid, 'u'||i||'@t' from generate_series(1,6) i;
insert into profiles(id,org_id,full_name,email,role)
select ('00000000-0000-0000-0000-00000000000'||i)::uuid, '00000000-0000-0000-0000-0000000000a1', r, r||'@t', r
from unnest(array['owner','admin','accountant','sales','warehouse']) with ordinality x(r,i);
insert into feature_flags(org_id,feature_key,enabled) values ('00000000-0000-0000-0000-0000000000a1','hr',false);
insert into suppliers(id,org_id,name) values
 ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000a1','S1'),
 ('00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000a1','S2');
insert into products(id,org_id,sku,name) values ('00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000a1','P','P');
insert into stock_levels(org_id,product_id,quantity) values ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000c1',10);
insert into invoices(id,org_id,invoice_number,type,supplier_id,total_amount,status) values
 ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-0000000000a1','PUR-1','purchase','00000000-0000-0000-0000-0000000000b1',100,'draft');
insert into payments(id,org_id,invoice_id,amount) values
 ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000d1',10);

set role authenticated;
-- owner
set test.uid = '00000000-0000-0000-0000-000000000001';
select t_check('owner cannot extend trial', $q$update organizations set trial_ends_at = now()+interval '1 year'$q$, 'deny');
select t_check('owner edits org name', $q$update organizations set name = 'A2'$q$, 'ok');
select t_check('owner org RPC works', $q$select update_organization('A3', null)$q$, 'ok');
select t_check('owner cannot enable flag', $q$update feature_flags set enabled = true$q$, 'deny');
select t_check('owner reads flags', $q$select * from feature_flags$q$, 'ok');
select t_check('create_org revoked', $q$select create_organization_and_owner('x','y','z')$q$, 'deny');
-- sales
set test.uid = '00000000-0000-0000-0000-000000000004';
select t_check('sales cannot delete invoice', $q$delete from invoices$q$, 'none');
select t_check('sales cannot delete payment', $q$delete from payments$q$, 'none');
select t_check('sales cannot change payment amount', $q$update payments set amount = 1$q$, 'deny');
select t_check('sales client-merge party_id', $q$update payments set party_id = party_id$q$, 'ok');
select t_check('sales cannot set stock', $q$update stock_levels set quantity = 999$q$, 'none');
select t_check('sales stock RPC works', $q$select apply_stock_delta('00000000-0000-0000-0000-0000000000c1', -1)$q$, 'ok');
select t_check('sales record_payment RPC works', $q$select record_payment(gen_random_uuid(),null,null,5,current_date,'cash','','',
  '[{"invoice_id":"00000000-0000-0000-0000-0000000000d1","amount":5}]')$q$, 'ok');
select t_check('sales invoice confirmed status', $q$update invoices set status = 'confirmed'$q$, 'ok');
-- warehouse
set test.uid = '00000000-0000-0000-0000-000000000005';
select t_check('warehouse cannot edit normal invoice', $q$update invoices set total_amount = 1$q$, 'deny');
select t_check('warehouse cannot insert normal invoice', $q$insert into invoices(org_id,invoice_number,type) values ('00000000-0000-0000-0000-0000000000a1','INV-9','sale')$q$, 'deny');
select t_check('warehouse cannot delete normal invoice', $q$delete from invoices$q$, 'none');
select t_check('warehouse supplier merge (upsert)', $q$insert into invoices(id,org_id,invoice_number,type,supplier_id,total_amount,status)
  select id,org_id,invoice_number,type,'00000000-0000-0000-0000-0000000000b2',total_amount,status from invoices where invoice_number='PUR-1'
  on conflict (id) do update set supplier_id = excluded.supplier_id$q$, 'ok');
select t_check('warehouse contractor invoice', $q$insert into invoices(id,org_id,invoice_number,type,supplier_id,total_amount,status)
  values ('00000000-0000-0000-0000-0000000000d2','00000000-0000-0000-0000-0000000000a1','MFG-1','purchase','00000000-0000-0000-0000-0000000000b1',50,'confirmed')
  on conflict (id) do update set total_amount = excluded.total_amount$q$, 'ok');
select t_check('warehouse contractor item (no product)', $q$insert into invoice_items(invoice_id,product_id,quantity,unit_price,total_price)
  values ('00000000-0000-0000-0000-0000000000d2',null,1,50,50)$q$, 'ok');
select t_check('warehouse cannot add item to normal invoice', $q$insert into invoice_items(invoice_id,product_id,quantity,unit_price,total_price)
  values ('00000000-0000-0000-0000-0000000000d1',null,1,1,1)$q$, 'deny');
select t_check('warehouse manufacturing order columns', $q$insert into manufacturing_orders(org_id,contractor_supplier_id,contractor_invoice_id,costs_externally_recorded)
  values ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000d2',true)$q$, 'ok');
delete from invoice_items where invoice_id = '00000000-0000-0000-0000-0000000000d2';
select t_check('warehouse deletes unpaid contractor invoice', $q$delete from invoices where invoice_number='MFG-1'$q$, 'ok');
select t_check('warehouse stocktake-page direct update', $q$update stock_levels set quantity = 8$q$, 'ok');
select t_check('warehouse cannot delete stock row', $q$delete from stock_levels$q$, 'none');
-- accountant
set test.uid = '00000000-0000-0000-0000-000000000003';
select t_check('accountant edits payment', $q$update payments set notes = 'x', amount = 11 where id = '00000000-0000-0000-0000-0000000000e1'$q$, 'ok');
select t_check('accountant cannot delete payment', $q$delete from payments$q$, 'none');
-- admin
set test.uid = '00000000-0000-0000-0000-000000000002';
select t_check('admin wipe payments', $q$delete from payments$q$, 'ok');
select t_check('admin wipe invoices', $q$delete from invoices$q$, 'ok');
select t_check('admin wipe stock', $q$delete from stock_levels$q$, 'ok');
reset role;
-- operator (SQL Editor) / service_role
select t_check('operator extends trial', $q$update organizations set trial_ends_at = now()+interval '14 days'$q$, 'ok');
set role service_role;
select t_check('service_role toggles flags', $q$update feature_flags set enabled = true$q$, 'ok');
reset role;
