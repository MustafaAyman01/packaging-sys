-- مراجعة كشوف الحساب وعزل org_id (قراءة فقط). شغّله من SQL Editor.
-- 1) مراجع عابرة بين المنشآت (المفروض صفر صفوف)
select 'invoice→client' as chk, i.id from invoices i join clients c on c.id = i.client_id where c.org_id <> i.org_id
union all select 'invoice→supplier', i.id from invoices i join suppliers s on s.id = i.supplier_id where s.org_id <> i.org_id
union all select 'payment→invoice', p.id from payments p join invoices i on i.id = p.invoice_id where i.org_id <> p.org_id
union all select 'payment→party(client)', p.id from payments p join clients c on c.id = p.party_id where p.party_type = 'client' and c.org_id <> p.org_id
union all select 'payment→party(supplier)', p.id from payments p join suppliers s on s.id = p.party_id where p.party_type = 'supplier' and s.org_id <> p.org_id
union all select 'item→invoice/product', ii.id from invoice_items ii join invoices i on i.id = ii.invoice_id join products pr on pr.id = ii.product_id where pr.org_id <> i.org_id
union all select 'return→invoice', r.id from invoice_returns r join invoices i on i.id = r.invoice_id where i.org_id <> r.org_id;

-- 2) جداول فيها org_id بدون RLS
select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
   and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped);

-- 3) رصيد كل عميل/مورد من الفواتير والدفعات غير المخصصة (نفس معادلة getPartyBalance)
select 'client' as party_type, c.org_id, c.id, c.name,
       coalesce((select sum(i.total_amount - i.paid_amount) from invoices i
                  where i.client_id = c.id and i.type = 'sale' and i.status <> 'cancelled'), 0)
     - coalesce((select sum(p.amount) from payments p
                  where p.invoice_id is null and p.party_type = 'client' and p.party_id = c.id), 0) as balance
  from clients c
union all
select 'supplier', s.org_id, s.id, s.name,
       coalesce((select sum(i.total_amount - i.paid_amount) from invoices i
                  where i.supplier_id = s.id and i.type = 'purchase' and i.status <> 'cancelled'), 0)
     - coalesce((select sum(p.amount) from payments p
                  where p.invoice_id is null and p.party_type = 'supplier' and p.party_id = s.id), 0)
  from suppliers s
order by 1, 2, 5 desc;

-- 4) فواتير مرتجع قيمتها المسجلة في invoice_returns لا تطابق الفرق في الإجمالي (للمراجعة اليدوية)
select i.id, i.invoice_number, i.total_amount, coalesce(sum(r.total_amount), 0) as returned_value
  from invoices i join invoice_returns r on r.invoice_id = i.id
 group by i.id, i.invoice_number, i.total_amount;
