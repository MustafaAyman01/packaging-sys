-- ============================================================
-- إصلاح حسابات الخزنة (الخطوة 2):
--  1) عدم خصم الراتب النقدي مرتين (المصروف فقط يُخصم؛ salary_payments لم تعد تُخصم)
--  2) رد نقدي من الخزنة في المرتجعات (record_invoice_return + p_refund_method)
--  3) عمود method على advances + خصم السلف النقدية من الخزنة
-- آمن لإعادة التشغيل (idempotent).
-- ============================================================
begin;

alter table public.advances add column if not exists method text not null default 'cash';

-- ---------- get_cash_session_summary ----------
-- SECURITY DEFINER (مع فحص المؤسسة) عشان الكاشير يقرأ المصروفات/السلف حتى لو مالوش صلاحية HR.
create or replace function public.get_cash_session_summary(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org_id uuid := public.get_my_org_id();
  v_session record;
  v_end_time timestamptz;
  v_cash_in_payments numeric;
  v_cash_out_payments numeric;
  v_cash_in_vouchers numeric;
  v_cash_out_vouchers numeric;
  v_cash_expenses numeric;
  v_cash_salaries numeric;
  v_cash_advances numeric;
  v_expected numeric;
begin
  if v_org_id is null then
    raise exception 'Not authorized';
  end if;

  select * into v_session from public.cash_sessions where id = p_session_id and org_id = v_org_id;
  if v_session.id is null then
    raise exception 'Cash session % not found in this organization', p_session_id;
  end if;

  v_end_time := coalesce(v_session.closed_at, now());

  select coalesce(sum(case
    when pay.invoice_id is not null then
      case when inv.type = 'sale' then pay.amount
           when inv.type = 'purchase' then -pay.amount
           else 0 end
    else
      case when pay.party_type = 'client' then pay.amount
           when pay.party_type = 'supplier' then -pay.amount
           else 0 end
  end) filter (where (case
    when pay.invoice_id is not null then inv.type = 'sale'
    else pay.party_type = 'client' end)), 0)
  into v_cash_in_payments
  from public.payments pay
  left join public.invoices inv on inv.id = pay.invoice_id
  where pay.org_id = v_org_id and pay.method = 'cash'
    and pay.created_at >= v_session.opened_at and pay.created_at < v_end_time;

  select coalesce(sum(pay.amount), 0) into v_cash_out_payments
  from public.payments pay
  left join public.invoices inv on inv.id = pay.invoice_id
  where pay.org_id = v_org_id and pay.method = 'cash'
    and pay.created_at >= v_session.opened_at and pay.created_at < v_end_time
    and ((pay.invoice_id is not null and inv.type = 'purchase') or (pay.invoice_id is null and pay.party_type = 'supplier'));

  -- يشمل الرد النقدي للمرتجعات (سند صرف/قبض تلقائي)
  select coalesce(sum(amount), 0) into v_cash_in_vouchers
  from public.cash_vouchers
  where org_id = v_org_id and method = 'cash' and type = 'receipt'
    and created_at >= v_session.opened_at and created_at < v_end_time;

  select coalesce(sum(amount), 0) into v_cash_out_vouchers
  from public.cash_vouchers
  where org_id = v_org_id and method = 'cash' and type = 'payment'
    and created_at >= v_session.opened_at and created_at < v_end_time;

  -- المصروفات العادية (بدون الرواتب)
  select coalesce(sum(amount), 0) into v_cash_expenses
  from public.expenses
  where org_id = v_org_id and method = 'cash'
    and coalesce(category, '') <> 'رواتب'
    and created_at >= v_session.opened_at and created_at < v_end_time;

  -- الرواتب النقدية: تُخصم مرة واحدة فقط من مصروف الراتب (صافي المدفوع فعلياً).
  -- salary_payments لا تُخصم هنا لأن صرف الراتب يسجّل مصروفاً مقابلاً.
  select coalesce(sum(amount), 0) into v_cash_salaries
  from public.expenses
  where org_id = v_org_id and method = 'cash'
    and coalesce(category, '') = 'رواتب'
    and created_at >= v_session.opened_at and created_at < v_end_time;

  -- السلف النقدية المصروفة أثناء الجلسة (خصمها من الراتب لاحقاً لا يؤثر على الخزنة)
  select coalesce(sum(amount), 0) into v_cash_advances
  from public.advances
  where org_id = v_org_id and method = 'cash'
    and created_at >= v_session.opened_at and created_at < v_end_time;

  v_expected := v_session.opening_balance
    + v_cash_in_payments - v_cash_out_payments
    + v_cash_in_vouchers - v_cash_out_vouchers
    - v_cash_expenses - v_cash_salaries - v_cash_advances;

  return jsonb_build_object(
    'session_id', v_session.id,
    'status', v_session.status,
    'opening_balance', v_session.opening_balance,
    'cash_in_payments', v_cash_in_payments,
    'cash_out_payments', v_cash_out_payments,
    'cash_in_vouchers', v_cash_in_vouchers,
    'cash_out_vouchers', v_cash_out_vouchers,
    'cash_expenses', v_cash_expenses,
    'cash_salaries', v_cash_salaries,
    'cash_advances', v_cash_advances,
    'expected_balance', v_expected
  );
end;
$$;

revoke execute on function public.get_cash_session_summary(uuid) from public, anon;
grant execute on function public.get_cash_session_summary(uuid) to authenticated;

-- ---------- record_invoice_return (مع خيار الرد النقدي) ----------
drop function if exists public.record_invoice_return(uuid, uuid, jsonb, text);

create or replace function public.record_invoice_return(
  p_return_id uuid, p_invoice_id uuid, p_lines jsonb, p_reason text,
  p_refund_method text default 'credit'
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
  v_refund_method text := lower(coalesce(nullif(trim(p_refund_method), ''), 'credit'));
  v_client_name text;
begin
  if v_org_id is null or not public.can_edit_any_page(array['pos','invoices']) then
    raise exception 'Not authorized';
  end if;
  if p_return_id is null then
    raise exception 'p_return_id is required and cannot be null';
  end if;
  if v_refund_method not in ('cash', 'credit') then
    raise exception 'invalid refund method %', p_refund_method;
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

  -- العميل النقدي (بيع سريع): الرد نقدي دائماً حتى لا يتراكم رصيد دائن وهمي عليه
  if v_invoice.type = 'sale' and v_invoice.client_id is not null then
    select name into v_client_name from public.clients where id = v_invoice.client_id;
    if coalesce(v_client_name, '') like 'عميل نقدي%' then v_refund_method := 'cash'; end if;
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

    if v_refund_method = 'cash' then
      -- رد نقدي من الدرج: سند صرف (مبيعات) / قبض (مشتريات) بوقت الآن الفعلي،
      -- فيدخل في get_cash_session_summary للجلسة المفتوحة (cash_out_vouchers / cash_in_vouchers).
      if not exists (select 1 from public.cash_sessions where org_id = v_org_id and status = 'open') then
        raise exception 'لا توجد جلسة خزنة مفتوحة — افتح الخزنة أولاً لتنفيذ رد نقدي';
      end if;
      insert into public.cash_vouchers (org_id, type, amount, voucher_date, party_name, method, notes, created_by)
      values (
        v_org_id,
        case when v_invoice.type = 'sale' then 'payment' else 'receipt' end,
        v_credit_amount, current_date,
        'مرتجع فاتورة ' || v_invoice.invoice_number, 'cash',
        'رد نقدي من الخزنة — مرتجع ' || p_return_id::text, auth.uid()
      );
    else
      insert into public.payments (id, org_id, invoice_id, amount, payment_date, method, reference_number, notes, party_type, party_id, idempotency_key, created_by)
      values (
        gen_random_uuid(), v_org_id, null, v_credit_amount, current_date, 'other', '',
        'رصيد ناتج عن مرتجع فاتورة ' || v_invoice.invoice_number, v_party_type, v_party_id,
        md5(p_return_id::text || ':credit')::uuid, auth.uid()
      );
    end if;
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
    'credit_issued', case when v_refund_method = 'cash' then 0 else v_credit_amount end,
    'cash_refunded', case when v_refund_method = 'cash' then v_credit_amount else 0 end,
    'new_total_amount', v_new_total,
    'new_paid_amount', v_new_paid
  );
end;
$BODY2$;

revoke execute on function public.record_invoice_return(uuid, uuid, jsonb, text, text) from public, anon;
grant execute on function public.record_invoice_return(uuid, uuid, jsonb, text, text) to authenticated;

commit;
