-- ============================================================
-- Schema drift + تشديد RLS (منشآت / feature_flags / فواتير / دفعات / مخزون)
-- يعتمد على: 20261209000000 (can_edit_any_page) وما بعده.
-- آمن لإعادة التشغيل (idempotent). لا يحذف ولا يعدّل أي بيانات.
-- ============================================================
begin;

-- ─── 1) Schema drift ────────────────────────────────────────
-- أعمدة المقاول التي يكتبها ManufacturingOrders.jsx / sync.js.
-- بدون FK عمدًا: الواجهة ترسل أمر التصنيع وفاتورته في طلبين متوازيين (الترتيب غير مضمون).
-- costs_externally_recorded = false للأوامر القديمة، فتظل تكلفتها محسوبة في التقارير كما هي.
alter table public.manufacturing_orders add column if not exists contractor_supplier_id uuid;
alter table public.manufacturing_orders add column if not exists contractor_invoice_id uuid;
alter table public.manufacturing_orders add column if not exists costs_externally_recorded boolean default false;

-- بنود فاتورة المقاول خدمات بلا منتج (product_id = null)
alter table public.invoice_items alter column product_id drop not null;

-- حالات الفاتورة: الواجهة تستخدم confirmed (STATUS_LABELS وفواتير المقاول).
-- نوسّع القيد فقط: لا نحذف أي قيمة مسموحة حاليًا أو موجودة في البيانات.
do $$
declare
  v_def text;
  v_required text[] := array['draft','confirmed','partial','paid','cancelled'];
  v_current text[];
  v_all text[];
begin
  select pg_get_constraintdef(oid) into v_def
    from pg_constraint
   where conrelid = 'public.invoices'::regclass and conname = 'invoices_status_check';

  select coalesce(array_agg(distinct m[1]), '{}') into v_current
    from regexp_matches(coalesce(v_def, ''), '''([a-zA-Z_]+)''', 'g') m;

  if v_def is not null and v_required <@ v_current then
    return;
  end if;

  select array_agg(distinct s) into v_all from (
    select unnest(v_required || v_current) as s
    union
    select status from public.invoices
  ) x where s is not null;

  alter table public.invoices drop constraint if exists invoices_status_check;
  execute format(
    'alter table public.invoices add constraint invoices_status_check check (status = any (%L::text[]))',
    v_all);
end $$;

-- ─── 2) الفترة التجريبية و feature_flags وإنشاء المنشآت ──────
-- RLS لا يقيّد أعمدة بعينها، لذلك نستخدم trigger (SECURITY INVOKER):
-- طلبات المتصفح المباشرة فقط (anon/authenticated) تُرفض؛
-- service_role و SQL Editor ودوال SECURITY DEFINER لا تتأثر.
create or replace function public.guard_organization_protected_columns()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if current_user in ('anon', 'authenticated')
     and (new.trial_ends_at is distinct from old.trial_ends_at or new.id is distinct from old.id) then
    raise exception 'تعديل فترة التجربة أو معرّف المنشأة متاح لمشغّل النظام فقط'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_organization_columns on public.organizations;
create trigger trg_guard_organization_columns before update on public.organizations
  for each row execute function public.guard_organization_protected_columns();

-- feature_flags: قراءة فقط لمستخدمي المنشأة (الواجهة لا تكتب فيه أصلًا)
drop policy if exists features_update_owner on public.feature_flags;
revoke insert, update, delete, truncate on public.feature_flags from anon, authenticated;

-- create_organization_and_owner: لا يوجد أي مسار في الواجهة يناديها، وكانت تسمح لأي
-- حساب مسجّل بإنشاء منشأة بلا تاريخ انتهاء تجربة. نسحبها من المستخدمين.
-- (لإعادة التسجيل الذاتي لاحقًا:
--   grant execute on function public.create_organization_and_owner(text,text,text) to authenticated;)
create or replace function public.create_organization_and_owner(p_org_name text, p_full_name text, p_email text)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if exists (select 1 from public.profiles where id = auth.uid()) then
    raise exception 'User already has a profile';
  end if;
  if coalesce(trim(p_org_name), '') = '' then
    raise exception 'اسم المنشأة مطلوب';
  end if;

  insert into public.organizations (name, name_ar)
  values (p_org_name, p_org_name)
  returning id into v_org_id;

  -- البريد من الـ JWT أولًا، لا من قيمة يرسلها العميل
  insert into public.profiles (id, org_id, full_name, email, role)
  values (auth.uid(), v_org_id, p_full_name, coalesce(auth.jwt()->>'email', p_email), 'owner');

  insert into public.feature_flags (org_id, feature_key, enabled) values
    (v_org_id, 'core', true),
    (v_org_id, 'manufacturing', true),
    (v_org_id, 'hr', true),
    (v_org_id, 'cash_vouchers', true),
    (v_org_id, 'csv_import', true),
    (v_org_id, 'eta_einvoice', false),
    (v_org_id, 'reports_advanced', true);

  return v_org_id;
end;
$$;

revoke execute on function public.create_organization_and_owner(text, text, text) from public, anon, authenticated;
grant execute on function public.create_organization_and_owner(text, text, text) to service_role;

-- ─── 3-أ) الفواتير ──────────────────────────────────────────
-- الحذف: owner/admin فقط. استثناء: فاتورة مقاول (MFG-) غير مدفوعة عند حذف أمر التصنيع.
drop policy if exists invoices_delete on public.invoices;
create policy invoices_delete on public.invoices for delete
  using (
    org_id = public.get_my_org_id() and (
      (public.is_admin_or_owner() and public.can_edit_any_page(array['invoices','manufacturing_orders']))
      or (
        public.can_edit_any_page(array['manufacturing_orders'])
        and type = 'purchase' and invoice_number like 'MFG-%' and coalesce(paid_amount, 0) = 0
        and not exists (select 1 from public.payments p where p.invoice_id = invoices.id)
      )
    )
  );

-- الإضافة/التعديل: من لا يملك إلا صلاحية التصنيع (مثل المخزن) يقتصر على فواتير المقاول،
-- مع السماح بدمج الموردين المكررين (تغيير supplier_id فقط).
-- trigger وليس policy لأن upsert يفحص WITH CHECK الخاص بالـ insert حتى للصفوف الموجودة.
create or replace function public.guard_invoice_client_writes()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if current_user not in ('anon', 'authenticated')
     or public.can_edit_any_page(array['invoices','pos','payments']) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- صف موجود = upsert، وسيُحكم عليه في فرع UPDATE
    if exists (select 1 from public.invoices i where i.id = new.id) then
      return new;
    end if;
    if new.type = 'purchase' and new.invoice_number like 'MFG-%' and coalesce(new.paid_amount, 0) = 0 then
      return new;
    end if;
  else
    if public.can_edit_any_page(array['manufacturing_orders'])
       and old.type = 'purchase' and new.type = 'purchase'
       and old.invoice_number like 'MFG-%' and new.invoice_number = old.invoice_number
       and new.paid_amount is not distinct from old.paid_amount then
      return new;
    end if;
    if public.can_edit_any_page(array['suppliers'])
       and (to_jsonb(new) - 'supplier_id' - 'updated_at') = (to_jsonb(old) - 'supplier_id' - 'updated_at') then
      return new;
    end if;
  end if;

  raise exception 'ليس لديك صلاحية إضافة أو تعديل هذه الفاتورة' using errcode = '42501';
end;
$$;

drop trigger if exists trg_guard_invoice_writes on public.invoices;
create trigger trg_guard_invoice_writes before insert or update on public.invoices
  for each row execute function public.guard_invoice_client_writes();

drop policy if exists invoice_items_insert on public.invoice_items;
create policy invoice_items_insert on public.invoice_items for insert
  with check (exists (
    select 1 from public.invoices i
     where i.id = invoice_items.invoice_id and i.org_id = public.get_my_org_id()
       and (public.can_edit_any_page(array['invoices','pos'])
            or (public.can_edit_any_page(array['manufacturing_orders'])
                and i.type = 'purchase' and i.invoice_number like 'MFG-%'))
  ));

drop policy if exists invoice_items_update on public.invoice_items;
create policy invoice_items_update on public.invoice_items for update
  using (exists (
    select 1 from public.invoices i
     where i.id = invoice_items.invoice_id and i.org_id = public.get_my_org_id()
       and (public.can_edit_any_page(array['invoices','pos'])
            or (public.can_edit_any_page(array['manufacturing_orders'])
                and i.type = 'purchase' and i.invoice_number like 'MFG-%'))
  ))
  with check (exists (
    select 1 from public.invoices i
     where i.id = invoice_items.invoice_id and i.org_id = public.get_my_org_id()
       and (public.can_edit_any_page(array['invoices','pos'])
            or (public.can_edit_any_page(array['manufacturing_orders'])
                and i.type = 'purchase' and i.invoice_number like 'MFG-%'))
  ));

drop policy if exists invoice_items_delete on public.invoice_items;
create policy invoice_items_delete on public.invoice_items for delete
  using (exists (
    select 1 from public.invoices i
     where i.id = invoice_items.invoice_id and i.org_id = public.get_my_org_id()
       and (public.can_edit_any_page(array['invoices','pos'])
            or (public.can_edit_any_page(array['manufacturing_orders'])
                and i.type = 'purchase' and i.invoice_number like 'MFG-%'))
  ));

-- ─── 3-ب) الدفعات ───────────────────────────────────────────
drop policy if exists payments_write on public.payments;
drop policy if exists payments_insert on public.payments;
drop policy if exists payments_update on public.payments;
drop policy if exists payments_delete on public.payments;
create policy payments_insert on public.payments for insert
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['payments','invoices','pos']));
create policy payments_update on public.payments for update
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['payments','invoices','pos']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['payments','invoices','pos']));
create policy payments_delete on public.payments for delete
  using (org_id = public.get_my_org_id() and public.is_admin_or_owner()
         and public.can_edit_any_page(array['payments']));

-- تعديل القيم المالية لدفعة مسجّلة يتطلب صلاحية شاشة المدفوعات
-- (دمج العملاء يغيّر party_id فقط فيظل يعمل).
create or replace function public.guard_payment_financial_columns()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if current_user in ('anon', 'authenticated')
     and not public.can_edit_any_page(array['payments'])
     and (new.amount, new.invoice_id, new.payment_date, new.method, new.reference_number,
          new.party_type, new.created_by, new.created_at)
         is distinct from
         (old.amount, old.invoice_id, old.payment_date, old.method, old.reference_number,
          old.party_type, old.created_by, old.created_at) then
    raise exception 'تعديل دفعة مسجّلة يتطلب صلاحية شاشة المدفوعات' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_payment_columns on public.payments;
create trigger trg_guard_payment_columns before update on public.payments
  for each row execute function public.guard_payment_financial_columns();

-- ─── 3-ج) أرصدة المخزون ─────────────────────────────────────
-- الكتابة المباشرة: المخزون / استيراد CSV فقط. البيع والشراء والتصنيع تمر عبر RPCs.
-- stock_movements: السياسات الحالية كافية (لا update، والحذف owner/admin فقط).
drop policy if exists stock_levels_write on public.stock_levels;
drop policy if exists stock_levels_insert on public.stock_levels;
drop policy if exists stock_levels_update on public.stock_levels;
drop policy if exists stock_levels_delete on public.stock_levels;
create policy stock_levels_insert on public.stock_levels for insert
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['stock','csv_import']));
create policy stock_levels_update on public.stock_levels for update
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['stock','csv_import']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['stock','csv_import']));
create policy stock_levels_delete on public.stock_levels for delete
  using (org_id = public.get_my_org_id() and public.is_admin_or_owner()
         and public.can_edit_any_page(array['stock','csv_import']));

commit;
