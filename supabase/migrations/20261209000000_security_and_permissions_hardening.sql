-- ============================================================================
-- أولوية #1: إغلاق الثغرات الأمنية وتقوية صلاحيات المستخدمين و RLS ودوال الـ RPC
-- ============================================================================
-- يعالج النقاط الحرجة التالية:
--   1) تفعيل إيقاف المستخدمين المعطلين (profiles.is_active = false) فعلياً في كل
--      الجداول ودوال الـ RPC عن طريق get_my_org_id() و get_my_role().
--   2) منع المستخدم من تعديل صلاحيات الشاشات (allowed_pages) لنفسه، وحماية حساب
--      المالك (owner) من التعطيل أو خفض الرتبة أو تعديل الصلاحيات بواسطة admin.
--   3) إضافة دالة reactivate_member لإعادة تفعيل المستخدم المعطّل بأمان، وتقوية
--      redeem_invite بقفل الصف والتحقق من البريد الإلكتروني ومنع دور owner.
--   4) فرض مستوى صلاحية الشاشة (غير مسموح / مشاهدة فقط / تعديل) على مستوى قاعدة
--      البيانات (RLS + RPCs)، مع إصلاح تعارضات دور المحاسب (attendance / employees /
--      expenses) ودور المبيعات والمخزن (حذف بنود الفاتورة عند تعديلها / فاتورة المقاول)،
--      وإغلاق الجداول المالية المفتوحة (payments / cash_vouchers / advances).
--   5) سحب صلاحية التنفيذ من الزوّار (anon) على باقي دوال الـ RPC الأساسية.
-- ============================================================================

begin;

-- ─── 1) ربط الهوية والدور بشرط الحساب النشط (is_active = true) ──────────────

create or replace function public.get_my_org_id()
returns uuid
language sql
stable security definer
set search_path to 'public'
as $$
  select org_id from public.profiles where id = auth.uid() and is_active = true
$$;

create or replace function public.get_my_role()
returns text
language sql
stable security definer
set search_path to 'public'
as $$
  select role from public.profiles where id = auth.uid() and is_active = true
$$;

create or replace function public.is_admin_or_owner()
returns boolean
language sql
stable security definer
set search_path to 'public'
as $$
  select coalesce(public.get_my_role() in ('owner', 'admin'), false)
$$;


-- ─── 2) دوال فحص صلاحيات الشاشات (none / view / edit) داخل قاعدة البيانات ───

-- الأدوار الافتراضية لكل شاشة (مطابقة تماماً لـ navItemsAll في src/app/App.jsx)
create or replace function public.page_default_roles(p_page text)
returns text[]
language sql
immutable
set search_path to ''
as $$
  select case p_page
    when 'dashboard'            then array['owner','admin']
    when 'pos'                  then array['owner','admin','accountant','sales']
    when 'invoices'             then array['owner','admin','accountant','sales']
    when 'clients'              then array['owner','admin','accountant','sales']
    when 'products'             then array['owner','admin','accountant','sales','warehouse']
    when 'stock'                then array['owner','admin','warehouse']
    when 'manufacturing_orders' then array['owner','admin','warehouse']
    when 'suppliers'            then array['owner','admin','accountant','warehouse']
    when 'payments'             then array['owner','admin','accountant']
    when 'cash_vouchers'        then array['owner','admin','accountant']
    when 'cash_register'        then array['owner','admin','accountant']
    when 'expenses'             then array['owner','admin','accountant']
    when 'hr'                   then array['owner','admin','accountant']
    when 'csv_import'           then array['owner','admin']
    when 'reports'              then array['owner','admin','accountant']
    when 'activity_log'         then array['owner','admin']
    when 'settings'             then array['owner','admin','accountant','sales','warehouse','staff']
    else array['owner']
  end;
$$;

-- هل المستخدم مسموح له بمشاهدة (view أو edit) أي شاشة من القائمة؟
create or replace function public.has_any_page_view(p_pages text[])
returns boolean
language plpgsql
stable security definer
set search_path to 'public'
as $$
declare
  v_role text;
  v_allowed jsonb;
  v_active boolean;
  v_pg text;
begin
  select role, allowed_pages, is_active
    into v_role, v_allowed, v_active
    from public.profiles
   where id = auth.uid();

  if v_role is null or not coalesce(v_active, false) then
    return false;
  end if;
  if v_role = 'owner' then
    return true;
  end if;

  if v_allowed is not null then
    if jsonb_typeof(v_allowed) = 'array' then
      return exists (select 1 from unnest(p_pages) pg where v_allowed ? pg);
    elsif jsonb_typeof(v_allowed) = 'object' then
      return exists (
        select 1 from unnest(p_pages) pg
         where (v_allowed ->> pg) in ('view', 'edit')
      );
    end if;
    return false;
  end if;

  foreach v_pg in array p_pages loop
    if v_role = any(public.page_default_roles(v_pg)) then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

-- هل المستخدم مسموح له بالتعديل (edit) في أي شاشة من القائمة؟
-- (وضع "مشاهدة فقط" view يرجّع false، فيمنع أي كتابة في الجداول أو الدوال)
create or replace function public.can_edit_any_page(p_pages text[])
returns boolean
language plpgsql
stable security definer
set search_path to 'public'
as $$
declare
  v_role text;
  v_allowed jsonb;
  v_active boolean;
  v_pg text;
begin
  select role, allowed_pages, is_active
    into v_role, v_allowed, v_active
    from public.profiles
   where id = auth.uid();

  if v_role is null or not coalesce(v_active, false) then
    return false;
  end if;
  if v_role = 'owner' then
    return true;
  end if;

  if v_allowed is not null then
    if jsonb_typeof(v_allowed) = 'array' then
      return exists (select 1 from unnest(p_pages) pg where v_allowed ? pg);
    elsif jsonb_typeof(v_allowed) = 'object' then
      return exists (
        select 1 from unnest(p_pages) pg
         where (v_allowed ->> pg) = 'edit'
      );
    end if;
    return false;
  end if;

  foreach v_pg in array p_pages loop
    if v_role = any(public.page_default_roles(v_pg)) then
      return true;
    end if;
  end loop;
  return false;
end;
$$;


-- ─── 3) منع تصعيد الصلاحيات الذاتي وحماية حساب المالك (owner) ────────────────

create or replace function public.prevent_self_privilege_escalation()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  -- أ) منع أي مستخدم من تعديل دوره أو منشأته أو تفعيله أو صلاحيات شاشاته لنفسه
  if old.id = auth.uid() then
    if new.role is distinct from old.role then
      raise exception 'لا يمكنك تعديل صلاحيتك (role) بنفسك';
    end if;
    if new.org_id is distinct from old.org_id then
      raise exception 'لا يمكنك تغيير المنشأة التابع لها بنفسك';
    end if;
    if new.is_active is distinct from old.is_active then
      raise exception 'لا يمكنك تعديل حالة تفعيل حسابك بنفسك';
    end if;
    if new.allowed_pages is distinct from old.allowed_pages and old.role <> 'owner' then
      raise exception 'لا يمكنك تعديل صلاحيات الشاشات لنفسك';
    end if;
  end if;

  -- ب) حماية حساب المالك (owner) من التعديل أو التعطيل بواسطة أي مستخدم آخر،
  --    ومنع ترقية أي عضو لدور owner عبر تحديث الجدول
  if auth.uid() is not null then
    if old.role = 'owner' and old.id <> auth.uid() then
      raise exception 'لا يمكن تعديل أو تعطيل حساب مالك المنشأة';
    end if;
    if new.role = 'owner' and old.role is distinct from 'owner' then
      raise exception 'لا يمكن منح دور مالك المنشأة (owner)';
    end if;
  end if;

  return new;
end;
$$;


-- ─── 4) تقوية دوال إدارة الفريق والدعوات ────────────────────────────────────

create or replace function public.update_member_role(p_profile_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_target record;
begin
  if not public.is_admin_or_owner() then
    raise exception 'Not authorized';
  end if;
  if p_profile_id = auth.uid() then
    raise exception 'لا يمكنك تعديل دورك بنفسك';
  end if;
  if p_role is null or p_role not in ('admin', 'accountant', 'sales', 'warehouse', 'staff') then
    raise exception 'دور غير صالح';
  end if;

  select id, org_id, role into v_target from public.profiles where id = p_profile_id;
  if v_target.id is null or v_target.org_id is distinct from public.get_my_org_id() then
    raise exception 'Cannot modify member outside your organization';
  end if;
  if v_target.role = 'owner' then
    raise exception 'لا يمكن تعديل دور مالك المنشأة';
  end if;

  update public.profiles set role = p_role where id = p_profile_id;
end;
$$;

create or replace function public.deactivate_member(p_profile_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_target record;
begin
  if not public.is_admin_or_owner() then
    raise exception 'Not authorized';
  end if;
  if p_profile_id = auth.uid() then
    raise exception 'لا يمكنك تعطيل حسابك بنفسك';
  end if;

  select id, org_id, role into v_target from public.profiles where id = p_profile_id;
  if v_target.id is null or v_target.org_id is distinct from public.get_my_org_id() then
    raise exception 'Cannot modify member outside your organization';
  end if;
  if v_target.role = 'owner' then
    raise exception 'لا يمكن تعطيل حساب مالك المنشأة';
  end if;

  update public.profiles set is_active = false where id = p_profile_id;
end;
$$;

create or replace function public.reactivate_member(p_profile_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_target record;
begin
  if not public.is_admin_or_owner() then
    raise exception 'Not authorized';
  end if;

  select id, org_id, role into v_target from public.profiles where id = p_profile_id;
  if v_target.id is null or v_target.org_id is distinct from public.get_my_org_id() then
    raise exception 'Cannot modify member outside your organization';
  end if;

  update public.profiles set is_active = true where id = p_profile_id;
end;
$$;

create or replace function public.update_member_permissions(p_profile_id uuid, p_allowed_pages jsonb)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_target record;
begin
  if not public.is_admin_or_owner() then
    raise exception 'Not authorized';
  end if;
  if p_profile_id = auth.uid() then
    raise exception 'لا يمكنك تعديل صلاحيات الشاشات لنفسك';
  end if;

  select id, org_id, role into v_target from public.profiles where id = p_profile_id;
  if v_target.id is null or v_target.org_id is distinct from public.get_my_org_id() then
    raise exception 'Cannot modify member outside your organization';
  end if;
  if v_target.role = 'owner' then
    raise exception 'لا يمكن تقييد صلاحيات مالك المنشأة';
  end if;

  update public.profiles
     set allowed_pages = p_allowed_pages
   where id = p_profile_id;
end;
$$;

create or replace function public.redeem_invite(p_code text, p_full_name text)
returns uuid
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_invite public.invites%rowtype;
  v_email text := coalesce(auth.jwt()->>'email', '');
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if exists (select 1 from public.profiles where id = auth.uid()) then
    raise exception 'User already has a profile';
  end if;

  select * into v_invite
    from public.invites
   where code = p_code and used = false
   for update;

  if v_invite.id is null then
    raise exception 'Invalid or already used invite code';
  end if;
  if v_invite.role = 'owner' or v_invite.role not in ('admin','accountant','sales','warehouse','staff') then
    raise exception 'Invalid invite role';
  end if;
  if coalesce(trim(v_invite.email), '') <> '' and lower(trim(v_invite.email)) <> lower(trim(v_email)) then
    raise exception 'هذا الكود مخصص لبريد إلكتروني آخر';
  end if;

  insert into public.profiles (id, org_id, full_name, email, role)
  values (auth.uid(), v_invite.org_id, p_full_name, v_email, v_invite.role);

  update public.invites set used = true where id = v_invite.id;

  return v_invite.org_id;
end;
$$;


-- ─── 5) تحديث سياسات RLS لتطبيق الصلاحيات وإصلاح تعارضات الأدوار ───────────

-- profiles: المستخدم يقدر يقرأ صفه الشخصي (عشان شاشة "تم تعطيل حسابك" تشتغل بوضوح)
-- وأعضاء منشأته لو هو نشط؛ وتعديل صفه الشخصي مشروط بـ is_active = true
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select
  using (id = auth.uid() or org_id = public.get_my_org_id());

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles for update
  using (id = auth.uid() and is_active = true)
  with check (id = auth.uid() and is_active = true);

-- categories & units
drop policy if exists categories_all on public.categories;
drop policy if exists categories_select on public.categories;
drop policy if exists categories_write on public.categories;
create policy categories_select on public.categories for select
  using (org_id = public.get_my_org_id());
create policy categories_write on public.categories for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['products','pos','invoices','manufacturing_orders','stock','csv_import']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['products','pos','invoices','manufacturing_orders','stock','csv_import']));

drop policy if exists units_all on public.units;
drop policy if exists units_select on public.units;
drop policy if exists units_write on public.units;
create policy units_select on public.units for select
  using (org_id = public.get_my_org_id());
create policy units_write on public.units for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['products','pos','invoices','manufacturing_orders','stock','csv_import']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['products','pos','invoices','manufacturing_orders','stock','csv_import']));

-- products
drop policy if exists products_insert on public.products;
drop policy if exists products_update on public.products;
drop policy if exists products_delete on public.products;
create policy products_insert on public.products for insert
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['products','pos','invoices','manufacturing_orders','stock','csv_import']));
create policy products_update on public.products for update
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['products','pos','invoices','manufacturing_orders','stock','csv_import']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['products','pos','invoices','manufacturing_orders','stock','csv_import']));
create policy products_delete on public.products for delete
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['products']));

-- clients & suppliers
drop policy if exists clients_all on public.clients;
drop policy if exists clients_select on public.clients;
drop policy if exists clients_write on public.clients;
drop policy if exists clients_delete on public.clients;
create policy clients_select on public.clients for select
  using (org_id = public.get_my_org_id());
create policy clients_write on public.clients for insert
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['clients','pos','csv_import']));
create policy clients_update on public.clients for update
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['clients','pos','csv_import']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['clients','pos','csv_import']));
create policy clients_delete on public.clients for delete
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['clients']));

drop policy if exists suppliers_all on public.suppliers;
drop policy if exists suppliers_select on public.suppliers;
drop policy if exists suppliers_write on public.suppliers;
drop policy if exists suppliers_update on public.suppliers;
drop policy if exists suppliers_delete on public.suppliers;
create policy suppliers_select on public.suppliers for select
  using (org_id = public.get_my_org_id());
create policy suppliers_write on public.suppliers for insert
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['suppliers','csv_import']));
create policy suppliers_update on public.suppliers for update
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['suppliers','csv_import']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['suppliers','csv_import']));
create policy suppliers_delete on public.suppliers for delete
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['suppliers']));

-- stock_levels & stock_movements
drop policy if exists stock_levels_all on public.stock_levels;
drop policy if exists stock_levels_select on public.stock_levels;
drop policy if exists stock_levels_write on public.stock_levels;
create policy stock_levels_select on public.stock_levels for select
  using (org_id = public.get_my_org_id());
create policy stock_levels_write on public.stock_levels for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['stock','products','pos','invoices','manufacturing_orders','csv_import']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['stock','products','pos','invoices','manufacturing_orders','csv_import']));

drop policy if exists stock_movements_insert on public.stock_movements;
drop policy if exists stock_movements_delete on public.stock_movements;
create policy stock_movements_insert on public.stock_movements for insert
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['stock','products','pos','invoices','manufacturing_orders','csv_import']));
create policy stock_movements_delete on public.stock_movements for delete
  using (org_id = public.get_my_org_id() and public.is_admin_or_owner() and public.can_edit_any_page(array['stock']));

-- manufacturing_orders (كانت بتتجاوز get_my_org_id() فكانت مفتوحة للمستخدم المعطّل)
drop policy if exists "select own org" on public.manufacturing_orders;
drop policy if exists "insert own org" on public.manufacturing_orders;
drop policy if exists "update own org" on public.manufacturing_orders;
drop policy if exists "delete own org" on public.manufacturing_orders;
drop policy if exists manufacturing_orders_select on public.manufacturing_orders;
drop policy if exists manufacturing_orders_write on public.manufacturing_orders;
create policy manufacturing_orders_select on public.manufacturing_orders for select
  using (org_id = public.get_my_org_id());
create policy manufacturing_orders_write on public.manufacturing_orders for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['manufacturing_orders']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['manufacturing_orders']));

-- invoices & invoice_items (مع إصلاح حذف البنود المعدّلة لدور المبيعات والمحاسب وحذف فاتورة المقاول غير المسددة)
drop policy if exists invoices_insert on public.invoices;
drop policy if exists invoices_update on public.invoices;
drop policy if exists invoices_delete on public.invoices;
create policy invoices_insert on public.invoices for insert
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['invoices','pos','payments','manufacturing_orders']));
create policy invoices_update on public.invoices for update
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['invoices','pos','payments','manufacturing_orders']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['invoices','pos','payments','manufacturing_orders']));
create policy invoices_delete on public.invoices for delete
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['invoices','manufacturing_orders']));

drop policy if exists invoice_items_insert on public.invoice_items;
drop policy if exists invoice_items_update on public.invoice_items;
drop policy if exists invoice_items_delete on public.invoice_items;
create policy invoice_items_insert on public.invoice_items for insert
  with check (
    exists (select 1 from public.invoices i where i.id = invoice_items.invoice_id and i.org_id = public.get_my_org_id())
    and public.can_edit_any_page(array['invoices','pos','manufacturing_orders'])
  );
create policy invoice_items_update on public.invoice_items for update
  using (
    exists (select 1 from public.invoices i where i.id = invoice_items.invoice_id and i.org_id = public.get_my_org_id())
    and public.can_edit_any_page(array['invoices','pos','manufacturing_orders'])
  )
  with check (
    exists (select 1 from public.invoices i where i.id = invoice_items.invoice_id and i.org_id = public.get_my_org_id())
    and public.can_edit_any_page(array['invoices','pos','manufacturing_orders'])
  );
create policy invoice_items_delete on public.invoice_items for delete
  using (
    exists (select 1 from public.invoices i where i.id = invoice_items.invoice_id and i.org_id = public.get_my_org_id())
    and public.can_edit_any_page(array['invoices','pos','manufacturing_orders'])
  );

-- payments & cash_vouchers & expenses
drop policy if exists payments_all on public.payments;
drop policy if exists payments_select on public.payments;
drop policy if exists payments_write on public.payments;
create policy payments_select on public.payments for select
  using (org_id = public.get_my_org_id());
create policy payments_write on public.payments for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['payments','invoices','pos']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['payments','invoices','pos']));

drop policy if exists cash_vouchers_all on public.cash_vouchers;
drop policy if exists cash_vouchers_select on public.cash_vouchers;
drop policy if exists cash_vouchers_write on public.cash_vouchers;
create policy cash_vouchers_select on public.cash_vouchers for select
  using (org_id = public.get_my_org_id());
create policy cash_vouchers_write on public.cash_vouchers for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['cash_vouchers']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['cash_vouchers']));

drop policy if exists expenses_insert on public.expenses;
drop policy if exists expenses_update on public.expenses;
drop policy if exists expenses_delete on public.expenses;
create policy expenses_insert on public.expenses for insert
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['expenses','hr','manufacturing_orders']));
create policy expenses_update on public.expenses for update
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['expenses','hr','manufacturing_orders']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['expenses','hr','manufacturing_orders']));
create policy expenses_delete on public.expenses for delete
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['expenses','hr','manufacturing_orders']));

-- HR: employees, salary_payments, attendance, penalties, advances
-- (إصلاح حرمان المحاسب من قراءة الحضور والغياب وإدارة الموظفين، وإغلاق جدول السلف أمام غير المصرح لهم)
drop policy if exists employees_select on public.employees;
drop policy if exists employees_write on public.employees;
create policy employees_select on public.employees for select
  using (org_id = public.get_my_org_id() and public.has_any_page_view(array['hr','csv_import','dashboard','reports']));
create policy employees_write on public.employees for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['hr','csv_import']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['hr','csv_import']));

drop policy if exists salary_payments_select on public.salary_payments;
drop policy if exists salary_payments_write on public.salary_payments;
create policy salary_payments_select on public.salary_payments for select
  using (org_id = public.get_my_org_id() and public.has_any_page_view(array['hr','cash_register','dashboard','reports']));
create policy salary_payments_write on public.salary_payments for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['hr']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['hr']));

drop policy if exists attendance_all on public.attendance;
drop policy if exists attendance_select on public.attendance;
drop policy if exists attendance_write on public.attendance;
create policy attendance_select on public.attendance for select
  using (org_id = public.get_my_org_id() and public.has_any_page_view(array['hr']));
create policy attendance_write on public.attendance for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['hr']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['hr']));

drop policy if exists penalties_select on public.penalties;
drop policy if exists penalties_write on public.penalties;
create policy penalties_select on public.penalties for select
  using (org_id = public.get_my_org_id() and public.has_any_page_view(array['hr']));
create policy penalties_write on public.penalties for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['hr']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['hr']));

drop policy if exists "Users can access their org advances" on public.advances;
drop policy if exists advances_select on public.advances;
drop policy if exists advances_write on public.advances;
create policy advances_select on public.advances for select
  using (org_id = public.get_my_org_id() and public.has_any_page_view(array['hr']));
create policy advances_write on public.advances for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['hr']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['hr']));

-- held_sales (الفواتير المعلقة في الكاشير)
drop policy if exists held_sales_all on public.held_sales;
drop policy if exists "Users can manage held sales in their org" on public.held_sales;
drop policy if exists held_sales_select on public.held_sales;
drop policy if exists held_sales_write on public.held_sales;
create policy held_sales_select on public.held_sales for select
  using (org_id = public.get_my_org_id());
create policy held_sales_write on public.held_sales for all
  using (org_id = public.get_my_org_id() and public.can_edit_any_page(array['pos']))
  with check (org_id = public.get_my_org_id() and public.can_edit_any_page(array['pos']));


-- ─── 6) فرض صلاحيات الكتابة داخل دوال العمليات (SECURITY DEFINER RPCs) ─────

create or replace function public.open_cash_session(p_opening_balance numeric, p_notes text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org_id uuid := public.get_my_org_id();
  v_opening numeric;
  v_last_closed record;
  v_new_session record;
begin
  if v_org_id is null or not public.can_edit_any_page(array['cash_register','pos']) then
    raise exception 'Not authorized';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_org_id::text || ':cash_session_open', 0));

  if exists (select 1 from public.cash_sessions where org_id = v_org_id and status = 'open') then
    raise exception 'يوجد بالفعل جلسة خزنة مفتوحة لهذه المنشأة';
  end if;

  if p_opening_balance is not null then
    v_opening := p_opening_balance;
  else
    select actual_closing_balance into v_last_closed
      from public.cash_sessions
     where org_id = v_org_id and status = 'closed'
     order by closed_at desc
     limit 1;

    if v_last_closed.actual_closing_balance is null then
      raise exception 'لا توجد جلسة سابقة لأخذ الرصيد الافتتاحي منها — أدخل رصيد افتتاحي يدويًا';
    end if;
    v_opening := v_last_closed.actual_closing_balance;
  end if;

  insert into public.cash_sessions (org_id, opened_by, opening_balance, notes)
  values (v_org_id, auth.uid(), v_opening, p_notes)
  returning * into v_new_session;

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org_id, auth.uid(), 'create', 'cash_sessions', v_new_session.id,
          jsonb_build_object('label', 'فتح جلسة خزنة برصيد افتتاحي ' || v_opening));

  return to_jsonb(v_new_session);
end;
$$;

create or replace function public.close_cash_session(
  p_session_id uuid,
  p_actual_closing_balance numeric,
  p_notes text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org_id uuid := public.get_my_org_id();
  v_session record;
  v_summary jsonb;
  v_expected numeric;
  v_updated record;
begin
  if v_org_id is null or not public.can_edit_any_page(array['cash_register']) then
    raise exception 'Not authorized';
  end if;

  select * into v_session from public.cash_sessions where id = p_session_id and org_id = v_org_id for update;
  if v_session.id is null then
    raise exception 'Cash session % not found in this organization', p_session_id;
  end if;

  if v_session.status = 'closed' then
    return jsonb_build_object('status', 'already_closed', 'session', to_jsonb(v_session));
  end if;

  v_summary := public.get_cash_session_summary(p_session_id);
  v_expected := (v_summary->>'expected_balance')::numeric;

  update public.cash_sessions
     set status = 'closed',
         closed_at = now(),
         closed_by = auth.uid(),
         expected_closing_balance = v_expected,
         actual_closing_balance = p_actual_closing_balance,
         difference = p_actual_closing_balance - v_expected,
         notes = p_notes
   where id = p_session_id
   returning * into v_updated;

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org_id, auth.uid(), 'update', 'cash_sessions', p_session_id,
          jsonb_build_object('label', 'إقفال جلسة خزنة — المتوقع: ' || v_expected || ' والفعلي: ' || p_actual_closing_balance));

  return jsonb_build_object('status', 'closed', 'session', to_jsonb(v_updated));
end;
$$;

create or replace function public.apply_stock_delta(p_product_id uuid, p_delta numeric)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org_id uuid := public.get_my_org_id();
  v_id uuid;
  v_prev numeric;
  v_new numeric;
begin
  if v_org_id is null or not public.can_edit_any_page(array['stock','products','pos','invoices','manufacturing_orders','csv_import']) then
    raise exception 'Not authorized';
  end if;
  if p_product_id is null or p_delta is null then
    raise exception 'p_product_id and p_delta are required';
  end if;
  if not exists (select 1 from public.products where id = p_product_id and org_id = v_org_id) then
    raise exception 'product % not found in this organization', p_product_id;
  end if;

  insert into public.stock_levels (org_id, product_id, quantity)
  values (v_org_id, p_product_id, 0)
  on conflict (org_id, product_id) do nothing;

  select id, quantity into v_id, v_prev
    from public.stock_levels
   where org_id = v_org_id and product_id = p_product_id
   for update;

  v_new := greatest(0, v_prev + p_delta);

  update public.stock_levels set quantity = v_new, updated_at = now() where id = v_id;

  return jsonb_build_object('id', v_id, 'previous', v_prev, 'quantity', v_new);
end;
$$;

create or replace function public.apply_stocktake(p_stocktake_id uuid, p_label text, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org_id uuid := public.get_my_org_id();
  v_row jsonb;
  v_pid uuid;
  v_counted numeric;
  v_expected numeric;
  v_id uuid;
  v_prev numeric;
  v_cost numeric;
  v_diff numeric;
  v_applied int := 0;
  v_unchanged int := 0;
  v_conflicts jsonb := '[]'::jsonb;
begin
  if v_org_id is null or not public.can_edit_any_page(array['stock']) then
    raise exception 'Not authorized';
  end if;
  if p_stocktake_id is null then
    raise exception 'p_stocktake_id is required';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'stocktake must include at least one row';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_stocktake_id::text, 0));
  if exists (select 1 from public.stock_movements where org_id = v_org_id and reference_id = p_stocktake_id) then
    return jsonb_build_object('status', 'already_applied');
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) as t(value)
  loop
    if (v_row->>'product_id') is null or (v_row->>'counted') is null or (v_row->>'expected') is null then
      raise exception 'each row needs product_id, counted and expected';
    end if;
    if (v_row->>'counted')::numeric < 0 then
      raise exception 'counted quantity cannot be negative (product %)', v_row->>'product_id';
    end if;
    if not exists (select 1 from public.products where id = (v_row->>'product_id')::uuid and org_id = v_org_id) then
      raise exception 'product % not found in this organization', v_row->>'product_id';
    end if;
  end loop;

  for v_row in select value from jsonb_array_elements(p_rows) as t(value) order by (value->>'product_id')
  loop
    v_pid := (v_row->>'product_id')::uuid;
    v_counted := (v_row->>'counted')::numeric;
    v_expected := (v_row->>'expected')::numeric;

    insert into public.stock_levels (org_id, product_id, quantity)
    values (v_org_id, v_pid, 0)
    on conflict (org_id, product_id) do nothing;

    select id, quantity into v_id, v_prev
      from public.stock_levels where org_id = v_org_id and product_id = v_pid for update;

    if v_prev <> v_expected then
      v_conflicts := v_conflicts || jsonb_build_object('product_id', v_pid, 'expected', v_expected, 'actual', v_prev);
      continue;
    end if;

    v_diff := v_counted - v_prev;
    if v_diff = 0 then
      v_unchanged := v_unchanged + 1;
      continue;
    end if;

    select coalesce(cost_price, 0) into v_cost from public.products where id = v_pid;

    update public.stock_levels set quantity = v_counted, updated_at = now() where id = v_id;

    insert into public.stock_movements (org_id, product_id, movement_type, quantity, unit_cost, reference_type, reference_id, notes, created_by)
    values (
      v_org_id, v_pid, case when v_diff > 0 then 'in' else 'out' end, abs(v_diff), v_cost,
      'adjustment', p_stocktake_id,
      coalesce(p_label, 'جرد') || ' — الرصيد الدفتري ' || v_prev || ' والفعلي ' || v_counted,
      auth.uid()
    );
    v_applied := v_applied + 1;
  end loop;

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org_id, auth.uid(), 'create', 'stocktake', p_stocktake_id,
          jsonb_build_object('label', 'جرد مخزون: ' || coalesce(p_label, ''), 'applied', v_applied,
                             'unchanged', v_unchanged, 'conflicts', jsonb_array_length(v_conflicts)));

  return jsonb_build_object('status', 'applied', 'applied', v_applied, 'unchanged', v_unchanged, 'conflicts', v_conflicts);
end;
$$;

create or replace function public.record_payment(
  p_idempotency_key uuid,
  p_party_type text,
  p_party_id uuid,
  p_amount numeric,
  p_payment_date date,
  p_method text,
  p_reference_number text,
  p_notes text,
  p_allocations jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org_id uuid := public.get_my_org_id();
  v_existing jsonb;
  v_total_allocated numeric := 0;
  v_unapplied numeric;
  v_alloc jsonb;
  v_invoice record;
  v_new_paid numeric;
  v_result jsonb := '[]'::jsonb;
  v_payment_id uuid;
  v_alloc_amount numeric;
  v_alloc_invoice_id uuid;
begin
  if v_org_id is null or not public.can_edit_any_page(array['payments','invoices','pos']) then
    raise exception 'Not authorized';
  end if;

  if p_idempotency_key is null then
    raise exception 'p_idempotency_key is required and cannot be null';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text, 0));

  if exists (select 1 from public.payments where org_id = v_org_id and idempotency_key = p_idempotency_key) then
    select jsonb_agg(to_jsonb(p)) into v_existing
      from public.payments p
     where org_id = v_org_id and idempotency_key = p_idempotency_key;
    return jsonb_build_object('status', 'already_applied', 'payments', v_existing);
  end if;

  if p_amount <= 0 then
    raise exception 'Payment amount must be positive';
  end if;

  if p_party_type is not null then
    if p_party_type not in ('client', 'supplier') then
      raise exception 'p_party_type must be ''client'' or ''supplier'' (got %)', p_party_type;
    end if;
    if p_party_id is null then
      raise exception 'p_party_id is required when p_party_type is provided';
    end if;
    if p_party_type = 'client' and not exists (
      select 1 from public.clients where id = p_party_id and org_id = v_org_id
    ) then
      raise exception 'client % not found in this organization', p_party_id;
    end if;
    if p_party_type = 'supplier' and not exists (
      select 1 from public.suppliers where id = p_party_id and org_id = v_org_id
    ) then
      raise exception 'supplier % not found in this organization', p_party_id;
    end if;
  end if;

  for v_alloc in select * from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb))
  loop
    if not (v_alloc ? 'invoice_id') or (v_alloc->>'invoice_id') is null then
      raise exception 'each allocation must include a non-null invoice_id';
    end if;
    if not (v_alloc ? 'amount') or (v_alloc->>'amount') is null then
      raise exception 'each allocation must include a non-null amount';
    end if;
    v_alloc_amount := (v_alloc->>'amount')::numeric;
    if v_alloc_amount <= 0 then
      raise exception 'each allocation amount must be positive (got % for invoice %)',
        v_alloc_amount, (v_alloc->>'invoice_id');
    end if;
    v_total_allocated := v_total_allocated + v_alloc_amount;
  end loop;

  if v_total_allocated > p_amount + 0.01 then
    raise exception 'Allocated amount (%) exceeds payment amount (%)', v_total_allocated, p_amount;
  end if;

  for v_alloc in select * from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb))
  loop
    v_alloc_invoice_id := (v_alloc->>'invoice_id')::uuid;
    v_alloc_amount := (v_alloc->>'amount')::numeric;

    select id, total_amount, paid_amount into v_invoice
      from public.invoices
     where id = v_alloc_invoice_id and org_id = v_org_id
     for update;

    if v_invoice.id is null then
      raise exception 'Invoice % not found in this organization', v_alloc_invoice_id;
    end if;

    v_new_paid := v_invoice.paid_amount + v_alloc_amount;
    if v_new_paid > v_invoice.total_amount + 0.01 then
      raise exception 'Payment would overpay invoice % (total %, already paid %, attempted +%)',
        v_invoice.id, v_invoice.total_amount, v_invoice.paid_amount, v_alloc_amount;
    end if;

    v_payment_id := case
      when v_alloc ? 'id' and (v_alloc->>'id') is not null then (v_alloc->>'id')::uuid
      else gen_random_uuid()
    end;

    insert into public.payments (
      id, org_id, invoice_id, amount, payment_date, method, reference_number, notes,
      party_type, party_id, idempotency_key, created_by
    ) values (
      v_payment_id, v_org_id, v_invoice.id, v_alloc_amount, p_payment_date, p_method,
      p_reference_number, p_notes, p_party_type, p_party_id, p_idempotency_key, auth.uid()
    );

    update public.invoices
       set paid_amount = least(v_new_paid, total_amount),
           status = case when v_new_paid >= total_amount - 0.01 then 'paid' else 'partial' end
     where id = v_invoice.id;

    v_result := v_result || jsonb_build_object(
      'invoice_id', v_invoice.id, 'payment_id', v_payment_id, 'amount', v_alloc_amount
    );
  end loop;

  v_unapplied := p_amount - v_total_allocated;
  if v_unapplied > 0.01 then
    v_payment_id := gen_random_uuid();
    insert into public.payments (
      id, org_id, invoice_id, amount, payment_date, method, reference_number, notes,
      party_type, party_id, idempotency_key, created_by
    ) values (
      v_payment_id, v_org_id, null, v_unapplied, p_payment_date, p_method,
      p_reference_number, coalesce(p_notes, '') || ' (مقدم غير مخصص لفاتورة)', p_party_type, p_party_id,
      p_idempotency_key, auth.uid()
    );
    v_result := v_result || jsonb_build_object('invoice_id', null, 'payment_id', v_payment_id, 'amount', v_unapplied);
  end if;

  return jsonb_build_object('status', 'applied', 'payments', v_result);
end;
$$;

create or replace function public.create_invoice_with_effects(
  p_invoice_id uuid,
  p_type text,
  p_client_id uuid,
  p_supplier_id uuid,
  p_invoice_date date,
  p_due_date date,
  p_discount_amount numeric,
  p_tax_rate numeric,
  p_notes text,
  p_items jsonb,
  p_payment jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $BODY$
declare
  v_org_id uuid := public.get_my_org_id();
  v_existing_invoice record;
  v_item jsonb;
  v_qty numeric;
  v_price numeric;
  v_disc numeric;
  v_line_total numeric;
  v_subtotal numeric := 0;
  v_taxable numeric;
  v_tax_amount numeric;
  v_total_amount numeric;
  v_year_prefix text;
  v_next_num int;
  v_invoice_number text;
  v_invoice record;
  v_item_id uuid;
  v_product_id uuid;
  v_current_qty numeric;
  v_true_delta numeric;
  v_payment_result jsonb := null;
  v_payment_idempotency_key uuid;
  v_items_result jsonb := '[]'::jsonb;
  v_pay_amount numeric;
begin
  if v_org_id is null or not public.can_edit_any_page(array['pos','invoices']) then
    raise exception 'Not authorized';
  end if;

  if p_invoice_id is null then
    raise exception 'p_invoice_id is required and cannot be null';
  end if;

  if p_type not in ('sale', 'purchase') then
    raise exception 'p_type must be sale or purchase (got %)', p_type;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_invoice_id::text, 0));

  select * into v_existing_invoice from public.invoices where id = p_invoice_id and org_id = v_org_id;
  if v_existing_invoice.id is not null then
    return jsonb_build_object('status', 'already_applied', 'invoice', to_jsonb(v_existing_invoice));
  end if;

  if p_type = 'sale' then
    if p_client_id is null then
      raise exception 'p_client_id is required for a sale invoice';
    end if;
    if not exists (select 1 from public.clients where id = p_client_id and org_id = v_org_id) then
      raise exception 'client % not found in this organization', p_client_id;
    end if;
  else
    if p_supplier_id is null then
      raise exception 'p_supplier_id is required for a purchase invoice';
    end if;
    if not exists (select 1 from public.suppliers where id = p_supplier_id and org_id = v_org_id) then
      raise exception 'supplier % not found in this organization', p_supplier_id;
    end if;
  end if;

  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'invoice must have at least one item';
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    if not (v_item ? 'product_id') or (v_item->>'product_id') is null then
      raise exception 'each item must include a non-null product_id';
    end if;
    v_product_id := (v_item->>'product_id')::uuid;

    if not exists (select 1 from public.products where id = v_product_id and org_id = v_org_id) then
      raise exception 'product % not found in this organization', v_product_id;
    end if;

    v_qty := coalesce((v_item->>'quantity')::numeric, 0);
    v_price := coalesce((v_item->>'unit_price')::numeric, -1);
    v_disc := coalesce((v_item->>'discount_percent')::numeric, 0);

    if v_qty <= 0 then
      raise exception 'item quantity must be positive (got %)', v_qty;
    end if;
    if v_price < 0 then
      raise exception 'item unit_price cannot be negative (got %)', v_price;
    end if;
    if v_disc < 0 or v_disc > 100 then
      raise exception 'item discount_percent must be between 0 and 100 (got %)', v_disc;
    end if;

    v_line_total := v_qty * v_price * (1 - v_disc / 100);
    v_subtotal := v_subtotal + v_line_total;
  end loop;

  if coalesce(p_discount_amount, 0) < 0 or coalesce(p_discount_amount, 0) > v_subtotal then
    raise exception 'discount_amount (%) must be between 0 and subtotal (%)', p_discount_amount, v_subtotal;
  end if;

  v_taxable := v_subtotal - coalesce(p_discount_amount, 0);
  v_tax_amount := v_taxable * (coalesce(p_tax_rate, 0) / 100);
  v_total_amount := v_taxable + v_tax_amount;

  perform pg_advisory_xact_lock(hashtextextended(v_org_id::text || ':invoice_number:' || p_type, 0));

  v_year_prefix := (case when p_type = 'sale' then 'INV' else 'PUR' end)
                   || '-' || extract(year from current_date)::int::text || '-';

  select coalesce(max(
    case
      when substring(invoice_number from length(v_year_prefix) + 1) ~ '^[0-9]+$'
      then substring(invoice_number from length(v_year_prefix) + 1)::int
      else 0
    end
  ), 0) + 1
  into v_next_num
  from public.invoices
  where org_id = v_org_id
    and type = p_type
    and invoice_number like v_year_prefix || '%';

  v_invoice_number := v_year_prefix || lpad(v_next_num::text, 3, '0');

  insert into public.invoices (
    id, org_id, invoice_number, type, client_id, supplier_id,
    invoice_date, due_date,
    subtotal, discount_amount, tax_rate, tax_amount, total_amount, paid_amount, status, notes, created_by
  ) values (
    p_invoice_id, v_org_id, v_invoice_number, p_type, p_client_id, p_supplier_id,
    p_invoice_date, p_due_date,
    v_subtotal, coalesce(p_discount_amount, 0), coalesce(p_tax_rate, 0), v_tax_amount, v_total_amount,
    0,
    'draft',
    p_notes, auth.uid()
  );

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_item_id := case
      when v_item ? 'id' and (v_item->>'id') is not null then (v_item->>'id')::uuid
      else gen_random_uuid()
    end;
    v_product_id := (v_item->>'product_id')::uuid;
    v_qty := (v_item->>'quantity')::numeric;
    v_price := (v_item->>'unit_price')::numeric;
    v_disc := coalesce((v_item->>'discount_percent')::numeric, 0);
    v_line_total := v_qty * v_price * (1 - v_disc / 100);

    insert into public.invoice_items (id, invoice_id, product_id, quantity, unit_price, discount_percent, total_price)
    values (v_item_id, p_invoice_id, v_product_id, v_qty, v_price, v_disc, v_line_total);

    v_true_delta := case when p_type = 'sale' then -v_qty else v_qty end;

    insert into public.stock_levels (org_id, product_id, quantity)
    values (v_org_id, v_product_id, 0)
    on conflict (org_id, product_id) do nothing;

    select quantity into v_current_qty
      from public.stock_levels
     where org_id = v_org_id and product_id = v_product_id
     for update;

    insert into public.stock_movements (org_id, product_id, movement_type, quantity, reference_type, reference_id, created_by)
    values (
      v_org_id, v_product_id,
      case when p_type = 'sale' then 'out' else 'in' end,
      v_qty, 'invoice', p_invoice_id, auth.uid()
    );

    update public.stock_levels
       set quantity = greatest(0, v_current_qty + v_true_delta), updated_at = now()
     where org_id = v_org_id and product_id = v_product_id;

    v_items_result := v_items_result || jsonb_build_object(
      'item_id', v_item_id, 'product_id', v_product_id, 'quantity', v_qty, 'total_price', v_line_total
    );
  end loop;

  if p_payment is not null and coalesce((p_payment->>'amount')::numeric, 0) > 0 then
    v_payment_idempotency_key := md5(p_invoice_id::text || ':payment')::uuid;
    v_pay_amount := (p_payment->>'amount')::numeric;
    if abs(v_pay_amount - v_total_amount) <= 0.01 then
      v_pay_amount := v_total_amount;
    end if;
    v_payment_result := public.record_payment(
      v_payment_idempotency_key,
      null, null,
      v_pay_amount,
      p_invoice_date,
      coalesce(p_payment->>'method', 'cash'),
      coalesce(p_payment->>'reference_number', ''),
      coalesce(p_payment->>'notes', ''),
      jsonb_build_array(jsonb_build_object(
        'id', gen_random_uuid(),
        'invoice_id', p_invoice_id,
        'amount', v_pay_amount
      ))
    );
  end if;

  select * into v_invoice from public.invoices where id = p_invoice_id;

  return jsonb_build_object(
    'status', 'created',
    'invoice', to_jsonb(v_invoice),
    'items', v_items_result,
    'payment', v_payment_result
  );
end;
$BODY$;

create or replace function public.record_invoice_return(
  p_return_id uuid, p_invoice_id uuid, p_lines jsonb, p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $BODY2$
declare
  v_org_id uuid := public.get_my_org_id();
  v_invoice record; v_line jsonb; v_item record; v_qty numeric; v_line_value numeric;
  v_total_return_value numeric := 0; v_new_subtotal numeric; v_new_tax numeric; v_new_total numeric;
  v_new_paid numeric; v_credit_amount numeric := 0; v_party_type text; v_party_id uuid;
  v_product_id uuid; v_current_qty numeric; v_return_delta numeric; v_existing_return record;
begin
  if v_org_id is null or not public.can_edit_any_page(array['pos','invoices']) then
    raise exception 'Not authorized';
  end if;
  if p_return_id is null then
    raise exception 'p_return_id is required and cannot be null';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_return_id::text, 0));

  select * into v_existing_return from public.invoice_returns where id = p_return_id and org_id = v_org_id;
  if v_existing_return.id is not null then
    return jsonb_build_object('status', 'already_applied', 'return', to_jsonb(v_existing_return));
  end if;

  select * into v_invoice from public.invoices where id = p_invoice_id and org_id = v_org_id for update;
  if v_invoice.id is null then
    raise exception 'invoice % not found in this organization', p_invoice_id;
  end if;

  if p_lines is null or jsonb_array_length(p_lines) = 0 then
    raise exception 'return must include at least one line';
  end if;

  for v_line in select * from jsonb_array_elements(p_lines)
  loop
    select ii.*, inv.org_id as inv_org_id
      into v_item
      from public.invoice_items ii
      join public.invoices inv on inv.id = ii.invoice_id
     where ii.id = (v_line->>'invoice_item_id')::uuid and ii.invoice_id = p_invoice_id
     for update;

    if v_item.id is null or v_item.inv_org_id <> v_org_id then
      raise exception 'invoice item % not found on this invoice', (v_line->>'invoice_item_id');
    end if;

    v_qty := coalesce((v_line->>'quantity')::numeric, 0);
    if v_qty <= 0 then
      raise exception 'return quantity must be positive for item %', v_item.id;
    end if;
    if v_qty > (v_item.quantity - v_item.returned_quantity) then
      raise exception 'cannot return % — only % remaining to return for this line',
        v_qty, (v_item.quantity - v_item.returned_quantity);
    end if;

    v_line_value := v_qty * v_item.unit_price * (1 - v_item.discount_percent / 100);
    v_total_return_value := v_total_return_value + v_line_value;

    update public.invoice_items set returned_quantity = returned_quantity + v_qty where id = v_item.id;

    v_product_id := v_item.product_id;
    v_return_delta := case when v_invoice.type = 'sale' then v_qty else -v_qty end;

    insert into public.stock_levels (org_id, product_id, quantity)
    values (v_org_id, v_product_id, 0)
    on conflict (org_id, product_id) do nothing;

    select quantity into v_current_qty
      from public.stock_levels where org_id = v_org_id and product_id = v_product_id for update;

    insert into public.stock_movements (org_id, product_id, movement_type, quantity, reference_type, reference_id, created_by)
    values (
      v_org_id, v_product_id,
      case when v_invoice.type = 'sale' then 'return_in' else 'return_out' end,
      v_qty, 'return', p_return_id, auth.uid()
    );

    update public.stock_levels
       set quantity = greatest(0, v_current_qty + v_return_delta), updated_at = now()
     where org_id = v_org_id and product_id = v_product_id;
  end loop;

  v_new_subtotal := v_invoice.subtotal - v_total_return_value;
  v_new_tax := (v_new_subtotal - v_invoice.discount_amount) * (v_invoice.tax_rate / 100);
  v_new_total := (v_new_subtotal - v_invoice.discount_amount) + v_new_tax;

  v_new_paid := v_invoice.paid_amount;
  if v_new_paid > v_new_total then
    v_credit_amount := v_new_paid - v_new_total;
    v_new_paid := v_new_total;

    v_party_type := case when v_invoice.type = 'sale' then 'client' else 'supplier' end;
    v_party_id := coalesce(v_invoice.client_id, v_invoice.supplier_id);

    insert into public.payments (id, org_id, invoice_id, amount, payment_date, method, reference_number, notes, party_type, party_id, idempotency_key, created_by)
    values (
      gen_random_uuid(), v_org_id, null, v_credit_amount, current_date, 'other', '',
      'رصيد ناتج عن مرتجع فاتورة ' || v_invoice.invoice_number, v_party_type, v_party_id,
      md5(p_return_id::text || ':credit')::uuid, auth.uid()
    );
  end if;

  update public.invoices
     set subtotal = v_new_subtotal,
         tax_amount = v_new_tax,
         total_amount = v_new_total,
         paid_amount = v_new_paid,
         status = case when v_new_paid >= v_new_total then 'paid' when v_new_paid > 0 then 'partial' else 'draft' end,
         notes = coalesce(v_invoice.notes, '') || ' | مرتجع: ' || coalesce(p_reason, 'بدون سبب محدد')
   where id = p_invoice_id;

  insert into public.invoice_returns (id, org_id, invoice_id, reason, total_amount, created_by)
  values (p_return_id, v_org_id, p_invoice_id, p_reason, v_total_return_value, auth.uid());

  return jsonb_build_object(
    'status', 'applied',
    'return_value', v_total_return_value,
    'credit_issued', v_credit_amount,
    'new_total_amount', v_new_total,
    'new_paid_amount', v_new_paid
  );
end;
$BODY2$;


-- ─── 7) سحب صلاحية التنفيذ من الزوّار (anon / public) على كل الدوال ──────────

do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in (
         'get_my_org_id', 'get_my_role', 'is_admin_or_owner',
         'page_default_roles', 'has_any_page_view', 'can_edit_any_page',
         'create_organization_and_owner', 'redeem_invite',
         'update_member_role', 'deactivate_member', 'reactivate_member', 'update_member_permissions',
         'update_organization', 'update_organization_details',
         'record_payment', 'create_invoice_with_effects', 'record_invoice_return',
         'open_cash_session', 'close_cash_session', 'get_cash_session_summary',
         'apply_stock_delta', 'apply_stocktake'
       )
  loop
    execute format('revoke execute on function %s from public', r.sig);
    execute format('revoke execute on function %s from anon', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
  end loop;
end $$;

commit;
