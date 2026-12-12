-- ============================================================
-- عزل org_id وسلامة كشوف الحساب (الخطوة 4):
--  1) تأكيد تفعيل RLS على كل جدول فيه org_id وله سياسات (ما بنفعّلهاش على جدول بلا سياسات عشان ما نقفلهوش).
--  2) Triggers تمنع ربط سجل بسجل تابع لمنشأة تانية (invoices→clients/suppliers، payments→invoices/clients/suppliers،
--     invoice_items→invoices/products) حتى لو الـ id اتخمّن — RLS لوحده بيحمي الصف نفسه مش المراجع اللي جواه.
--  3) فهارس لكشف الحساب.
-- آمن لإعادة التشغيل (idempotent).
-- ============================================================
begin;

-- ---------- 1) RLS ----------
do $$
declare r record;
begin
  for r in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
       and exists (select 1 from pg_attribute a
                    where a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped)
  loop
    if exists (select 1 from pg_policy p where p.polrelid = ('public.' || quote_ident(r.relname))::regclass) then
      execute format('alter table public.%I enable row level security', r.relname);
      raise notice 'RLS enabled on public.%', r.relname;
    else
      raise warning 'public.% has org_id but no RLS and no policies — راجعها يدويًا', r.relname;
    end if;
  end loop;
end $$;

-- ---------- 2) منع المراجع العابرة بين المنشآت ----------
create or replace function public.enforce_same_org_refs()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org uuid;
  v_ref_org uuid;
begin
  if TG_TABLE_NAME = 'invoices' then
    v_org := NEW.org_id;
    if NEW.client_id is not null then
      select org_id into v_ref_org from public.clients where id = NEW.client_id;
      if v_ref_org is distinct from v_org then raise exception 'العميل لا يتبع نفس المنشأة'; end if;
    end if;
    if NEW.supplier_id is not null then
      select org_id into v_ref_org from public.suppliers where id = NEW.supplier_id;
      if v_ref_org is distinct from v_org then raise exception 'المورد لا يتبع نفس المنشأة'; end if;
    end if;

  elsif TG_TABLE_NAME = 'payments' then
    v_org := NEW.org_id;
    if NEW.invoice_id is not null then
      select org_id into v_ref_org from public.invoices where id = NEW.invoice_id;
      if v_ref_org is distinct from v_org then raise exception 'الفاتورة لا تتبع نفس المنشأة'; end if;
    end if;
    if NEW.party_id is not null then
      if NEW.party_type = 'client' then
        select org_id into v_ref_org from public.clients where id = NEW.party_id;
      elsif NEW.party_type = 'supplier' then
        select org_id into v_ref_org from public.suppliers where id = NEW.party_id;
      else
        v_ref_org := v_org;
      end if;
      if v_ref_org is distinct from v_org then raise exception 'العميل/المورد لا يتبع نفس المنشأة'; end if;
    end if;

  elsif TG_TABLE_NAME = 'invoice_items' then
    select org_id into v_org from public.invoices where id = NEW.invoice_id;
    if NEW.product_id is not null then
      select org_id into v_ref_org from public.products where id = NEW.product_id;
      if v_ref_org is distinct from v_org then raise exception 'المنتج لا يتبع نفس منشأة الفاتورة'; end if;
    end if;
  end if;

  return NEW;
end;
$$;

drop trigger if exists trg_same_org_invoices on public.invoices;
create trigger trg_same_org_invoices before insert or update of client_id, supplier_id, org_id on public.invoices
  for each row execute function public.enforce_same_org_refs();

drop trigger if exists trg_same_org_payments on public.payments;
create trigger trg_same_org_payments before insert or update of invoice_id, party_id, party_type, org_id on public.payments
  for each row execute function public.enforce_same_org_refs();

drop trigger if exists trg_same_org_invoice_items on public.invoice_items;
create trigger trg_same_org_invoice_items before insert or update of invoice_id, product_id on public.invoice_items
  for each row execute function public.enforce_same_org_refs();

-- ---------- 3) فهارس كشف الحساب ----------
create index if not exists idx_invoices_org_client on public.invoices (org_id, client_id);
create index if not exists idx_invoices_org_supplier on public.invoices (org_id, supplier_id);
create index if not exists idx_payments_org_party on public.payments (org_id, party_type, party_id);

commit;
