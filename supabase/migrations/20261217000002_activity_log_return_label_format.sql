-- إصلاح تنسيق المبلغ في وصف المرتجع (كان يظهر بأصفار كثيرة). idempotent.
create or replace function public.activity_log_on_invoice_return()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_no text;
begin
  select invoice_number into v_no from public.invoices where id = new.invoice_id;
  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (new.org_id, coalesce(auth.uid(), new.created_by), 'create', 'invoice_returns', new.id,
          jsonb_build_object('label', 'مرتجع فاتورة ' || coalesce(v_no, '—') || ' بقيمة '
                                       || trim_scale(round(coalesce(new.total_amount, 0), 2))::text
                                       || coalesce(' — ' || nullif(new.reason, ''), '')));
  return new;
end;
$$;

-- تصحيح السجلات التي أُنشئت بالتنسيق القديم
update public.activity_log a
   set details = jsonb_set(a.details, '{label}', to_jsonb(
         'مرتجع فاتورة ' || coalesce(i.invoice_number, '—') || ' بقيمة '
         || trim_scale(round(coalesce(r.total_amount, 0), 2))::text
         || coalesce(' — ' || nullif(r.reason, ''), '')))
  from public.invoice_returns r
  left join public.invoices i on i.id = r.invoice_id
 where a.table_name = 'invoice_returns' and a.record_id = r.id;
