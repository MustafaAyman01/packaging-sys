-- ============================================================
-- مسارات الفواتير والدفعات الذرّية (idempotent — آمن لإعادة التشغيل)
--  1) update_invoice_with_effects : تعديل فاتورة + بنودها + المخزون + حركاته في معاملة واحدة
--     (لا يلمس paid_amount ولا يولّد دفعات — المدفوع يُدار من جدول payments فقط)
--  2) update_payment_with_effects / delete_payment_with_effects : تعديل/حذف دفعة مع إعادة
--     احتساب الفاتورة في نفس المعاملة (ويحترم حارس الجلسات المقفولة)
--  3) create_invoice_with_effects : نفس الدالة السابقة + منع البيع الآجل/الجزئي على «عميل نقدي»
--  4) invoice_flows_ready : للواجهة لتعرف أن الـ migration متطبق (fallback قبله)
-- ============================================================
begin;

create or replace function public.invoice_flows_ready()
returns boolean language sql stable set search_path to 'public' as $$ select true $$;

create or replace function public._invoice_status_for(p_total numeric, p_paid numeric, p_current text)
returns text language sql immutable set search_path to 'public' as $$
  select case
    when p_paid >= p_total - 0.01 then 'paid'
    when p_paid > 0 then 'partial'
    when p_current in ('draft', 'confirmed') then p_current
    else 'draft'
  end
$$;

-- ─── إنشاء فاتورة (نفس السابق + منع الآجل على العميل النقدي) ──
drop function if exists public.create_invoice_with_effects(uuid, text, uuid, uuid, date, date, numeric, numeric, text, jsonb, jsonb);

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
  p_payment jsonb,
  p_initial_status text default null   -- 'confirmed' للفاتورة غير المدفوعة من شاشة الفواتير (الافتراضي draft)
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

  -- بيع آجل/جزئي على «عميل نقدي» ممنوع: دين العميل النقدي لا يظهر في المديونيات ولا يمكن تحصيله منها
  if p_type = 'sale' and exists (
       select 1 from public.clients c
        where c.id = p_client_id and c.org_id = v_org_id and c.name like 'عميل نقدي%'
     ) and coalesce((p_payment->>'amount')::numeric, 0) < v_total_amount - 0.01 then
    raise exception 'البيع على «عميل نقدي» لازم يتسدد بالكامل — اختر عميلًا مسجّلًا للبيع الآجل أو الجزئي';
  end if;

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
    case when p_initial_status = 'confirmed' then 'confirmed' else 'draft' end,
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

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org_id, auth.uid(), 'create', 'invoices', p_invoice_id, jsonb_build_object(
    'label', v_invoice_number,
    'new', jsonb_build_object('total_amount', v_invoice.total_amount, 'paid_amount', v_invoice.paid_amount, 'status', v_invoice.status, 'type', p_type)));

  return jsonb_build_object(
    'status', 'created',
    'invoice', to_jsonb(v_invoice),
    'items', v_items_result,
    'payment', v_payment_result
  );
end;
$BODY$;

-- ─── تعديل فاتورة ─────────────────────────────────────────────
create or replace function public.update_invoice_with_effects(
  p_invoice_id uuid,
  p_client_id uuid,
  p_supplier_id uuid,
  p_invoice_date date,
  p_due_date date,
  p_discount_amount numeric,
  p_tax_rate numeric,
  p_notes text,
  p_items jsonb,
  p_expected_updated_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $BODY3$
declare
  v_org_id uuid := public.get_my_org_id();
  v_inv record;
  v_item jsonb;
  v_qty numeric; v_price numeric; v_disc numeric; v_line numeric;
  v_subtotal numeric := 0; v_taxable numeric; v_tax numeric; v_total numeric;
  v_product_id uuid; v_item_id uuid;
  v_paid numeric; v_new_paid numeric;
  v_keep uuid[] := '{}';
  r record; v_delta numeric; v_stock_delta numeric; v_cur numeric;
  v_items_result jsonb := '[]'::jsonb;
  v_updated record;
begin
  if v_org_id is null or not public.can_edit_any_page(array['pos','invoices']) then
    raise exception 'Not authorized';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_invoice_id::text, 0));

  select * into v_inv from public.invoices where id = p_invoice_id and org_id = v_org_id for update;
  if v_inv.id is null then
    raise exception 'الفاتورة غير موجودة';
  end if;
  if v_inv.status = 'cancelled' then
    raise exception 'لا يمكن تعديل فاتورة ملغاة';
  end if;
  if p_expected_updated_at is not null and v_inv.updated_at <> p_expected_updated_at then
    raise exception 'الفاتورة اتعدلت من مكان تاني — حدّث الصفحة وحاول تاني' using errcode = '40001';
  end if;
  if exists (select 1 from public.invoice_items where invoice_id = p_invoice_id and returned_quantity > 0)
     or exists (select 1 from public.invoice_returns where invoice_id = p_invoice_id) then
    raise exception 'لا يمكن تعديل فاتورة عليها مرتجع';
  end if;

  if v_inv.type = 'sale' then
    if p_client_id is null or not exists (select 1 from public.clients where id = p_client_id and org_id = v_org_id) then
      raise exception 'العميل مطلوب وغير موجود في هذه المنشأة';
    end if;
  else
    if p_supplier_id is null or not exists (select 1 from public.suppliers where id = p_supplier_id and org_id = v_org_id) then
      raise exception 'المورد مطلوب وغير موجود في هذه المنشأة';
    end if;
  end if;

  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'الفاتورة لازم تحتوي على بند واحد على الأقل';
  end if;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_product_id := nullif(v_item->>'product_id', '')::uuid;
    -- بند بدون منتج مسموح فقط لو كان موجودًا أصلًا بنفس الفاتورة (مثل فواتير المقاول)
    if v_product_id is null then
      if not exists (select 1 from public.invoice_items
                      where id = nullif(v_item->>'id', '')::uuid and invoice_id = p_invoice_id and product_id is null) then
        raise exception 'كل بند لازم يحتوي على منتج';
      end if;
    elsif not exists (select 1 from public.products where id = v_product_id and org_id = v_org_id) then
      raise exception 'المنتج % غير موجود في هذه المنشأة', v_product_id;
    end if;
    v_qty := coalesce((v_item->>'quantity')::numeric, 0);
    v_price := coalesce((v_item->>'unit_price')::numeric, -1);
    v_disc := coalesce((v_item->>'discount_percent')::numeric, 0);
    if v_qty <= 0 then raise exception 'كمية البند لازم تكون أكبر من صفر'; end if;
    if v_price < 0 then raise exception 'سعر البند لا يمكن أن يكون سالبًا'; end if;
    if v_disc < 0 or v_disc > 100 then raise exception 'خصم البند لازم يكون بين 0 و100'; end if;
    v_subtotal := v_subtotal + v_qty * v_price * (1 - v_disc / 100);
  end loop;

  if coalesce(p_discount_amount, 0) < 0 or coalesce(p_discount_amount, 0) > v_subtotal then
    raise exception 'الخصم لازم يكون بين 0 وإجمالي البنود';
  end if;
  v_taxable := v_subtotal - coalesce(p_discount_amount, 0);
  v_tax := v_taxable * (coalesce(p_tax_rate, 0) / 100);
  v_total := v_taxable + v_tax;

  v_paid := coalesce(v_inv.paid_amount, 0);
  if v_total < v_paid - 0.01 then
    raise exception 'الإجمالي الجديد (%) أقل من المدفوع (%) — عدّل أو احذف الدفعات من شاشة المدفوعات أولًا', round(v_total, 2), round(v_paid, 2);
  end if;
  v_new_paid := least(v_paid, v_total);

  -- لا زيادة في الإجمالي بدون سداد على «عميل نقدي» (الجديد فقط — لا نكسر فواتير قديمة)
  if v_inv.type = 'sale'
     and exists (select 1 from public.clients c where c.id = p_client_id and c.org_id = v_org_id and c.name like 'عميل نقدي%')
     and v_total > v_new_paid + 0.01
     and (v_total > v_inv.total_amount + 0.01 or p_client_id is distinct from v_inv.client_id) then
    raise exception 'البيع على «عميل نقدي» لازم يتسدد بالكامل — اختر عميلًا مسجّلًا للبيع الآجل أو الجزئي';
  end if;

  -- أثر المخزون: صافي الفرق لكل منتج بين البنود القديمة والجديدة
  for r in
    select coalesce(o.product_id, n.product_id) as product_id,
           coalesce(n.qty, 0) - coalesce(o.qty, 0) as delta
      from (select product_id, sum(quantity) qty from public.invoice_items
             where invoice_id = p_invoice_id and product_id is not null group by product_id) o
      full join (select (e->>'product_id')::uuid product_id, sum((e->>'quantity')::numeric) qty
                   from jsonb_array_elements(p_items) e
                  where nullif(e->>'product_id', '') is not null group by 1) n
        on n.product_id = o.product_id
  loop
    v_delta := r.delta;
    continue when v_delta = 0;
    v_stock_delta := case when v_inv.type = 'sale' then -v_delta else v_delta end;

    insert into public.stock_levels (org_id, product_id, quantity)
    values (v_org_id, r.product_id, 0)
    on conflict (org_id, product_id) do nothing;

    select quantity into v_cur from public.stock_levels
     where org_id = v_org_id and product_id = r.product_id for update;

    insert into public.stock_movements (org_id, product_id, movement_type, quantity, notes, reference_type, reference_id, created_by)
    values (v_org_id, r.product_id,
            case when v_stock_delta < 0 then 'out' else 'in' end,
            abs(v_delta), 'تعديل فاتورة ' || v_inv.invoice_number, 'invoice', p_invoice_id, auth.uid());

    update public.stock_levels
       set quantity = greatest(0, v_cur + v_stock_delta), updated_at = now()
     where org_id = v_org_id and product_id = r.product_id;
  end loop;

  -- البنود: تحديث الموجود، إضافة الجديد، حذف ما أُزيل (returned_quantity محفوظ لأنها صفر هنا)
  for v_item in select * from jsonb_array_elements(p_items)
  loop
    v_product_id := nullif(v_item->>'product_id', '')::uuid;
    v_item_id := coalesce(nullif(v_item->>'id', '')::uuid, gen_random_uuid());
    v_qty := (v_item->>'quantity')::numeric;
    v_price := (v_item->>'unit_price')::numeric;
    v_disc := coalesce((v_item->>'discount_percent')::numeric, 0);
    v_line := v_qty * v_price * (1 - v_disc / 100);

    if exists (select 1 from public.invoice_items where id = v_item_id and invoice_id = p_invoice_id) then
      update public.invoice_items
         set product_id = v_product_id, quantity = v_qty, unit_price = v_price,
             discount_percent = v_disc, total_price = v_line
       where id = v_item_id;
    else
      insert into public.invoice_items (id, invoice_id, product_id, quantity, unit_price, discount_percent, total_price)
      values (v_item_id, p_invoice_id, v_product_id, v_qty, v_price, v_disc, v_line);
    end if;
    v_keep := v_keep || v_item_id;
    v_items_result := v_items_result || jsonb_build_object('item_id', v_item_id, 'product_id', v_product_id, 'quantity', v_qty, 'total_price', v_line);
  end loop;
  delete from public.invoice_items where invoice_id = p_invoice_id and not (id = any (v_keep));

  update public.invoices
     set client_id = case when v_inv.type = 'sale' then p_client_id else null end,
         supplier_id = case when v_inv.type = 'purchase' then p_supplier_id else null end,
         invoice_date = coalesce(p_invoice_date, invoice_date),
         due_date = p_due_date,
         subtotal = v_subtotal,
         discount_amount = coalesce(p_discount_amount, 0),
         tax_rate = coalesce(p_tax_rate, 0),
         tax_amount = v_tax,
         total_amount = v_total,
         paid_amount = v_new_paid,
         status = public._invoice_status_for(v_total, v_new_paid, v_inv.status),
         notes = p_notes
   where id = p_invoice_id
   returning * into v_updated;

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org_id, auth.uid(), 'update', 'invoices', p_invoice_id, jsonb_build_object(
    'label', v_inv.invoice_number,
    'old', jsonb_build_object('total_amount', v_inv.total_amount, 'paid_amount', v_inv.paid_amount, 'status', v_inv.status),
    'new', jsonb_build_object('total_amount', v_total, 'paid_amount', v_new_paid, 'status', v_updated.status)));

  return jsonb_build_object('status', 'updated', 'invoice', to_jsonb(v_updated), 'items', v_items_result);
end;
$BODY3$;

-- ─── تعديل دفعة ───────────────────────────────────────────────
create or replace function public.update_payment_with_effects(
  p_payment_id uuid,
  p_amount numeric,
  p_payment_date date,
  p_method text,
  p_reference_number text,
  p_notes text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $BODY4$
declare
  v_org_id uuid := public.get_my_org_id();
  v_pay record;
  v_inv record;
  v_method text := lower(coalesce(nullif(trim(p_method), ''), 'cash'));
  v_new_paid numeric;
  v_updated record;
  v_inv_out record;
begin
  if v_org_id is null or not public.can_edit_any_page(array['payments']) then
    raise exception 'Not authorized';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'مبلغ الدفعة لازم يكون أكبر من صفر';
  end if;
  if v_method not in ('cash','vodafone_cash','instapay','bank_transfer','check','other') then
    raise exception 'طريقة دفع غير مدعومة: %', p_method;
  end if;

  select * into v_pay from public.payments where id = p_payment_id and org_id = v_org_id for update;
  if v_pay.id is null then
    raise exception 'الدفعة غير موجودة';
  end if;

  if v_pay.invoice_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_pay.invoice_id::text, 0));
    select * into v_inv from public.invoices where id = v_pay.invoice_id and org_id = v_org_id for update;
    if v_inv.id is null then
      raise exception 'فاتورة الدفعة غير موجودة';
    end if;
    if v_inv.status = 'cancelled' then
      raise exception 'لا يمكن تعديل دفعة على فاتورة ملغاة';
    end if;
    v_new_paid := coalesce(v_inv.paid_amount, 0) - v_pay.amount + p_amount;
    if v_new_paid > v_inv.total_amount + 0.01 then
      raise exception 'المبلغ الجديد يتجاوز المتبقي على الفاتورة (المتبقي بدون هذه الدفعة: %)',
        round(v_inv.total_amount - (coalesce(v_inv.paid_amount, 0) - v_pay.amount), 2);
    end if;
    v_new_paid := greatest(0, least(v_new_paid, v_inv.total_amount));
  end if;

  -- الـ trigger (guard_closed_cash_window) يرفض هنا لو الدفعة النقدية تابعة لجلسة خزنة مقفولة
  -- فتتراجع المعاملة كلها ولا تتغير الدفعة ولا الفاتورة.
  update public.payments
     set amount = p_amount,
         payment_date = coalesce(p_payment_date, payment_date),
         method = v_method,
         reference_number = coalesce(p_reference_number, reference_number),
         notes = coalesce(p_notes, notes)
   where id = p_payment_id
   returning * into v_updated;

  if v_pay.invoice_id is not null then
    update public.invoices
       set paid_amount = v_new_paid,
           status = public._invoice_status_for(total_amount, v_new_paid, case when status in ('paid','partial') then 'draft' else status end)
     where id = v_pay.invoice_id
     returning * into v_inv_out;
  end if;

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org_id, auth.uid(), 'update', 'payments', p_payment_id, jsonb_build_object(
    'label', coalesce(v_inv.invoice_number, 'دفعة'),
    'old', jsonb_build_object('amount', v_pay.amount, 'method', v_pay.method, 'payment_date', v_pay.payment_date),
    'new', jsonb_build_object('amount', v_updated.amount, 'method', v_updated.method, 'payment_date', v_updated.payment_date)));

  return jsonb_build_object('status', 'updated', 'payment', to_jsonb(v_updated), 'invoice', case when v_inv_out.id is null then null else to_jsonb(v_inv_out) end);
end;
$BODY4$;

-- ─── حذف دفعة (owner/admin مع صلاحية المدفوعات — مطابق لسياسة payments_delete) ──
create or replace function public.delete_payment_with_effects(p_payment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $BODY5$
declare
  v_org_id uuid := public.get_my_org_id();
  v_pay record;
  v_inv record;
  v_new_paid numeric;
  v_inv_out record;
begin
  if v_org_id is null or not public.is_admin_or_owner() or not public.can_edit_any_page(array['payments']) then
    raise exception 'Not authorized';
  end if;

  select * into v_pay from public.payments where id = p_payment_id and org_id = v_org_id for update;
  if v_pay.id is null then
    raise exception 'الدفعة غير موجودة';
  end if;

  if v_pay.invoice_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_pay.invoice_id::text, 0));
    select * into v_inv from public.invoices where id = v_pay.invoice_id and org_id = v_org_id for update;
    if v_inv.id is not null then
      if v_inv.status = 'cancelled' then
        raise exception 'لا يمكن حذف دفعة على فاتورة ملغاة';
      end if;
      v_new_paid := greatest(0, coalesce(v_inv.paid_amount, 0) - v_pay.amount);
    end if;
  end if;

  delete from public.payments where id = p_payment_id;  -- يرفض لو تابعة لجلسة خزنة مقفولة

  if v_inv.id is not null then
    update public.invoices
       set paid_amount = v_new_paid,
           status = public._invoice_status_for(total_amount, v_new_paid, 'draft')
     where id = v_inv.id
     returning * into v_inv_out;
  end if;

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org_id, auth.uid(), 'delete', 'payments', p_payment_id, jsonb_build_object(
    'label', coalesce(v_inv.invoice_number, 'دفعة'),
    'old', jsonb_build_object('amount', v_pay.amount, 'method', v_pay.method, 'payment_date', v_pay.payment_date)));

  return jsonb_build_object('status', 'deleted', 'invoice', case when v_inv_out.id is null then null else to_jsonb(v_inv_out) end);
end;
$BODY5$;

-- ─── الصلاحيات ────────────────────────────────────────────────
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('create_invoice_with_effects', 'update_invoice_with_effects',
                         'update_payment_with_effects', 'delete_payment_with_effects',
                         'invoice_flows_ready', '_invoice_status_for')
  loop
    execute format('revoke execute on function %s from public', r.sig);
    execute format('revoke execute on function %s from anon', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
  end loop;
end $$;

commit;
