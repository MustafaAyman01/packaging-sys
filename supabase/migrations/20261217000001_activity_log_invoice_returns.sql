-- تسجيل المرتجعات في سجل الأنشطة: record_invoice_return لم يكن يكتب في activity_log.
-- Trigger على invoice_returns يغطي كل المسارات (POS / الفواتير) دون تعديل المنطق المالي. idempotent.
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
          jsonb_build_object('label', 'مرتجع فاتورة ' || coalesce(v_no, '—') || ' بقيمة ' || coalesce(new.total_amount, 0)
                                       || coalesce(' — ' || nullif(new.reason, ''), '')));
  return new;
end;
$$;

drop trigger if exists trg_activity_log_invoice_return on public.invoice_returns;
create trigger trg_activity_log_invoice_return
  after insert on public.invoice_returns
  for each row execute function public.activity_log_on_invoice_return();

-- استرجاع المرتجعات القديمة التي لم تُسجَّل (مرة واحدة، آمن لإعادة التشغيل)
insert into public.activity_log (org_id, user_id, action, table_name, record_id, details, created_at)
select r.org_id, r.created_by, 'create', 'invoice_returns', r.id,
       jsonb_build_object('label', 'مرتجع فاتورة ' || coalesce(i.invoice_number, '—') || ' بقيمة ' || coalesce(r.total_amount, 0)
                                    || coalesce(' — ' || nullif(r.reason, ''), '')),
       r.created_at
  from public.invoice_returns r
  left join public.invoices i on i.id = r.invoice_id
 where not exists (select 1 from public.activity_log a where a.table_name = 'invoice_returns' and a.record_id = r.id);
