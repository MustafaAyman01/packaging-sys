-- ============================================================
-- مراجعة حسابات الخزنة (الخطوة 3):
--  1) get_cash_session_summary: نافذة الجلسة تبدأ من إقفال الجلسة السابقة (بدون فجوات بين الجلسات)
--     + ملخص التحويلات غير النقدية (فودافون كاش / إنستاباي / بنكي...) للعرض فقط، لا تدخل في الدرج.
--  2) open_cash_session: رفض الرصيد السالب + تسجيل أي فرق بين الافتتاحي اليدوي وآخر إقفال.
--  3) record_payment: التحقق من طريقة الدفع وتطابق الفاتورة مع العميل/المورد ومنع الدفع على فاتورة ملغاة.
--  4) حماية الحركات النقدية داخل الجلسات المقفولة من التعديل/الحذف (تفادي فروق بأثر رجعي).
-- آمن لإعادة التشغيل (idempotent).
-- ============================================================
begin;

-- ---------- 1) ملخص الجلسة ----------
create or replace function public.get_cash_session_summary(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org_id uuid := public.get_my_org_id();
  v_session record;
  v_start timestamptz;
  v_end_time timestamptz;
  v_prev_closed timestamptz;
  v_cash_in_payments numeric;
  v_cash_out_payments numeric;
  v_cash_in_vouchers numeric;
  v_cash_out_vouchers numeric;
  v_cash_expenses numeric;
  v_cash_salaries numeric;
  v_cash_advances numeric;
  v_expected numeric;
  v_non_cash jsonb;
begin
  if v_org_id is null then
    raise exception 'Not authorized';
  end if;

  select * into v_session from public.cash_sessions where id = p_session_id and org_id = v_org_id;
  if v_session.id is null then
    raise exception 'Cash session % not found in this organization', p_session_id;
  end if;

  -- نهاية الجلسة السابقة (لو فيه) = بداية نافذة هذه الجلسة، فأي حركة بين الإقفال والفتح تتحسب مرة واحدة فقط
  select max(closed_at) into v_prev_closed
    from public.cash_sessions
   where org_id = v_org_id and status = 'closed' and id <> v_session.id and closed_at <= v_session.opened_at;
  v_start := coalesce(v_prev_closed, v_session.opened_at);
  v_end_time := coalesce(v_session.closed_at, now());

  -- مقبوضات العملاء (نقدي): فواتير بيع + دفعات على الحساب للعملاء
  select coalesce(sum(pay.amount), 0) into v_cash_in_payments
    from public.payments pay
    left join public.invoices inv on inv.id = pay.invoice_id
   where pay.org_id = v_org_id and pay.method = 'cash'
     and pay.created_at >= v_start and pay.created_at < v_end_time
     and ((pay.invoice_id is not null and inv.type = 'sale')
          or (pay.invoice_id is null and pay.party_type = 'client'));

  -- مدفوعات الموردين (نقدي)
  select coalesce(sum(pay.amount), 0) into v_cash_out_payments
    from public.payments pay
    left join public.invoices inv on inv.id = pay.invoice_id
   where pay.org_id = v_org_id and pay.method = 'cash'
     and pay.created_at >= v_start and pay.created_at < v_end_time
     and ((pay.invoice_id is not null and inv.type = 'purchase')
          or (pay.invoice_id is null and pay.party_type = 'supplier'));

  select coalesce(sum(amount), 0) into v_cash_in_vouchers
    from public.cash_vouchers
   where org_id = v_org_id and method = 'cash' and type = 'receipt'
     and created_at >= v_start and created_at < v_end_time;

  select coalesce(sum(amount), 0) into v_cash_out_vouchers
    from public.cash_vouchers
   where org_id = v_org_id and method = 'cash' and type = 'payment'
     and created_at >= v_start and created_at < v_end_time;

  select coalesce(sum(amount), 0) into v_cash_expenses
    from public.expenses
   where org_id = v_org_id and method = 'cash' and coalesce(category, '') <> 'رواتب'
     and created_at >= v_start and created_at < v_end_time;

  select coalesce(sum(amount), 0) into v_cash_salaries
    from public.expenses
   where org_id = v_org_id and method = 'cash' and coalesce(category, '') = 'رواتب'
     and created_at >= v_start and created_at < v_end_time;

  select coalesce(sum(amount), 0) into v_cash_advances
    from public.advances
   where org_id = v_org_id and method = 'cash'
     and created_at >= v_start and created_at < v_end_time;

  v_expected := v_session.opening_balance
    + v_cash_in_payments - v_cash_out_payments
    + v_cash_in_vouchers - v_cash_out_vouchers
    - v_cash_expenses - v_cash_salaries - v_cash_advances;

  -- صافي الحركة بكل طريقة غير نقدية (فودافون كاش، إنستاباي، بنكي...) — للمطابقة فقط، لا يؤثر على الدرج
  select coalesce(jsonb_object_agg(method, net), '{}'::jsonb) into v_non_cash
  from (
    select method, sum(amount) as net from (
      select pay.method, case
               when (pay.invoice_id is not null and inv.type = 'sale') or (pay.invoice_id is null and pay.party_type = 'client') then pay.amount
               when (pay.invoice_id is not null and inv.type = 'purchase') or (pay.invoice_id is null and pay.party_type = 'supplier') then -pay.amount
               else 0 end as amount
        from public.payments pay left join public.invoices inv on inv.id = pay.invoice_id
       where pay.org_id = v_org_id and pay.method <> 'cash' and pay.method <> 'other'
         and pay.created_at >= v_start and pay.created_at < v_end_time
      union all
      select method, case when type = 'receipt' then amount else -amount end
        from public.cash_vouchers
       where org_id = v_org_id and method <> 'cash'
         and created_at >= v_start and created_at < v_end_time
      union all
      select method, -amount from public.expenses
       where org_id = v_org_id and method <> 'cash'
         and created_at >= v_start and created_at < v_end_time
      union all
      select method, -amount from public.advances
       where org_id = v_org_id and method <> 'cash'
         and created_at >= v_start and created_at < v_end_time
    ) t group by method
  ) g;

  return jsonb_build_object(
    'session_id', v_session.id,
    'status', v_session.status,
    'window_start', v_start,
    'opening_balance', v_session.opening_balance,
    'cash_in_payments', v_cash_in_payments,
    'cash_out_payments', v_cash_out_payments,
    'cash_in_vouchers', v_cash_in_vouchers,
    'cash_out_vouchers', v_cash_out_vouchers,
    'cash_expenses', v_cash_expenses,
    'cash_salaries', v_cash_salaries,
    'cash_advances', v_cash_advances,
    'non_cash_net', v_non_cash,
    'expected_balance', v_expected
  );
end;
$$;

revoke execute on function public.get_cash_session_summary(uuid) from public, anon;
grant execute on function public.get_cash_session_summary(uuid) to authenticated;

-- ---------- 2) فتح الجلسة ----------
create or replace function public.open_cash_session(p_opening_balance numeric, p_notes text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org_id uuid := public.get_my_org_id();
  v_opening numeric;
  v_last_closing numeric;
  v_notes text := p_notes;
  v_new_session record;
begin
  if v_org_id is null or not public.can_edit_any_page(array['cash_register','pos']) then
    raise exception 'Not authorized';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_org_id::text || ':cash_session_open', 0));

  if exists (select 1 from public.cash_sessions where org_id = v_org_id and status = 'open') then
    raise exception 'يوجد بالفعل جلسة خزنة مفتوحة لهذه المنشأة';
  end if;

  select actual_closing_balance into v_last_closing
    from public.cash_sessions
   where org_id = v_org_id and status = 'closed'
   order by closed_at desc
   limit 1;

  if p_opening_balance is not null then
    v_opening := p_opening_balance;
  else
    if v_last_closing is null then
      raise exception 'لا توجد جلسة سابقة لأخذ الرصيد الافتتاحي منها — أدخل رصيد افتتاحي يدويًا';
    end if;
    v_opening := v_last_closing;
  end if;

  if v_opening < 0 then
    raise exception 'الرصيد الافتتاحي لا يمكن أن يكون سالبًا';
  end if;

  -- أي فرق بين الافتتاحي اليدوي وآخر إقفال يتسجل صراحةً في ملاحظات الجلسة (بدل ما يختفي)
  if v_last_closing is not null and abs(v_opening - v_last_closing) >= 0.01 then
    v_notes := trim(both ' ' from coalesce(v_notes, '') || ' ⚠️ افتتاحي يدوي ' || v_opening
      || ' يختلف عن آخر إقفال ' || v_last_closing || ' (فرق ' || (v_opening - v_last_closing) || ')');
  end if;

  insert into public.cash_sessions (org_id, opened_by, opening_balance, notes)
  values (v_org_id, auth.uid(), v_opening, v_notes)
  returning * into v_new_session;

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org_id, auth.uid(), 'create', 'cash_sessions', v_new_session.id,
          jsonb_build_object('label', 'فتح جلسة خزنة برصيد افتتاحي ' || v_opening));

  return to_jsonb(v_new_session);
end;
$$;

revoke execute on function public.open_cash_session(numeric, text) from public, anon;
grant execute on function public.open_cash_session(numeric, text) to authenticated;

-- ---------- 3) record_payment (تشديد التحقق) ----------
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
  v_method text := lower(coalesce(nullif(trim(p_method), ''), 'cash'));
begin
  if v_org_id is null or not public.can_edit_any_page(array['payments','invoices','pos']) then
    raise exception 'Not authorized';
  end if;

  if p_idempotency_key is null then
    raise exception 'p_idempotency_key is required and cannot be null';
  end if;

  if v_method not in ('cash','vodafone_cash','instapay','bank_transfer','check','other') then
    raise exception 'طريقة دفع غير مدعومة: %', p_method;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text, 0));

  if exists (select 1 from public.payments where org_id = v_org_id and idempotency_key = p_idempotency_key) then
    select jsonb_agg(to_jsonb(p)) into v_existing
      from public.payments p
     where org_id = v_org_id and idempotency_key = p_idempotency_key;
    return jsonb_build_object('status', 'already_applied', 'payments', v_existing);
  end if;

  if p_amount is null or p_amount <= 0 then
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

    select id, type, status, client_id, supplier_id, total_amount, paid_amount into v_invoice
      from public.invoices
     where id = v_alloc_invoice_id and org_id = v_org_id
     for update;

    if v_invoice.id is null then
      raise exception 'Invoice % not found in this organization', v_alloc_invoice_id;
    end if;
    if v_invoice.status = 'cancelled' then
      raise exception 'لا يمكن تسجيل دفعة على فاتورة ملغاة (%)', v_invoice.id;
    end if;
    if p_party_type = 'client' and (v_invoice.type <> 'sale' or v_invoice.client_id is distinct from p_party_id) then
      raise exception 'الفاتورة % لا تخص هذا العميل', v_invoice.id;
    end if;
    if p_party_type = 'supplier' and (v_invoice.type <> 'purchase' or v_invoice.supplier_id is distinct from p_party_id) then
      raise exception 'الفاتورة % لا تخص هذا المورد', v_invoice.id;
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
      v_payment_id, v_org_id, v_invoice.id, v_alloc_amount, p_payment_date, v_method,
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
    if p_party_type is null then
      raise exception 'مبلغ غير مخصص لفاتورة يتطلب تحديد العميل/المورد';
    end if;
    v_payment_id := gen_random_uuid();
    insert into public.payments (
      id, org_id, invoice_id, amount, payment_date, method, reference_number, notes,
      party_type, party_id, idempotency_key, created_by
    ) values (
      v_payment_id, v_org_id, null, v_unapplied, p_payment_date, v_method,
      p_reference_number, coalesce(p_notes, '') || ' (مقدم غير مخصص لفاتورة)', p_party_type, p_party_id,
      p_idempotency_key, auth.uid()
    );
    v_result := v_result || jsonb_build_object('invoice_id', null, 'payment_id', v_payment_id, 'amount', v_unapplied);
  end if;

  return jsonb_build_object('status', 'applied', 'payments', v_result);
end;
$$;

revoke execute on function public.record_payment(uuid, text, uuid, numeric, date, text, text, text, jsonb) from public, anon;
grant execute on function public.record_payment(uuid, text, uuid, numeric, date, text, text, text, jsonb) to authenticated;

-- ---------- 4) حماية الحركات النقدية داخل الجلسات المقفولة ----------
-- أي تعديل لمبلغ/طريقة/وقت حركة نقدية أو حذفها بعد إقفال الجلسة اللي بتغطيها كان بيغيّر الأرقام بأثر رجعي
-- من غير ما يتغير الرصيد المخزّن للجلسة (= فرق خفي). التصحيح الصحيح يكون بقيد عكسي (سند/مصروف جديد).
-- لا يسري على عمليات الخدمة (auth.uid() is null) ولا على الصفوف السابقة لأول جلسة خزنة.
create or replace function public.guard_closed_cash_window()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_locked boolean;
begin
  if auth.uid() is null then
    return case when TG_OP = 'DELETE' then OLD else NEW end;
  end if;

  if TG_OP = 'UPDATE'
     and NEW.amount is not distinct from OLD.amount
     and NEW.method is not distinct from OLD.method
     and NEW.created_at is not distinct from OLD.created_at then
    return NEW;
  end if;

  if OLD.method is distinct from 'cash' and (TG_OP = 'DELETE' or NEW.method is distinct from 'cash') then
    return case when TG_OP = 'DELETE' then OLD else NEW end;
  end if;

  select exists (
    select 1 from public.cash_sessions s
     where s.org_id = OLD.org_id and s.status = 'closed'
       and s.closed_at > OLD.created_at
       and OLD.created_at >= (select min(opened_at) from public.cash_sessions where org_id = OLD.org_id)
  ) into v_locked;

  if v_locked then
    raise exception 'لا يمكن تعديل أو حذف حركة نقدية تابعة لجلسة خزنة مقفولة — سجّل قيدًا عكسيًا (سند/مصروف) بدلًا من ذلك';
  end if;

  return case when TG_OP = 'DELETE' then OLD else NEW end;
end;
$$;

drop trigger if exists trg_guard_closed_cash_payments on public.payments;
create trigger trg_guard_closed_cash_payments before update or delete on public.payments
  for each row execute function public.guard_closed_cash_window();
drop trigger if exists trg_guard_closed_cash_vouchers on public.cash_vouchers;
create trigger trg_guard_closed_cash_vouchers before update or delete on public.cash_vouchers
  for each row execute function public.guard_closed_cash_window();
drop trigger if exists trg_guard_closed_cash_expenses on public.expenses;
create trigger trg_guard_closed_cash_expenses before update or delete on public.expenses
  for each row execute function public.guard_closed_cash_window();
drop trigger if exists trg_guard_closed_cash_advances on public.advances;
create trigger trg_guard_closed_cash_advances before update or delete on public.advances
  for each row execute function public.guard_closed_cash_window();

commit;
