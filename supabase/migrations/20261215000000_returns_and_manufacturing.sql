-- ============================================================
-- المرتجعات + أوامر التصنيع + المصروفات المرتبطة بها
-- آمن لإعادة التشغيل. لا يعدّل بيانات موجودة.
-- ============================================================
begin;

alter table public.expenses add column if not exists manufacturing_order_id uuid;
create index if not exists idx_expenses_mfg_order on public.expenses (manufacturing_order_id)
  where manufacturing_order_id is not null;

-- ─── 1) المرتجعات ───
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
  v_new_discount numeric; v_net_value numeric;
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

  if v_invoice.status = 'cancelled' then
    raise exception 'لا يمكن تسجيل مرتجع على فاتورة ملغاة';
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
    if v_product_id is null then continue; end if;  -- بنود الخدمات (مقاول) بلا مخزون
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

  -- مرتجعات قديمة سُجلت من شاشة الفواتير (بدون returned_quantity): نعرفها من حركات المخزون
  if exists (
    select 1 from (
      select ii.product_id, sum(ii.quantity) as qty, sum(ii.returned_quantity) as returned
        from public.invoice_items ii
       where ii.invoice_id = p_invoice_id and ii.product_id in (
         select i2.product_id from public.invoice_items i2
          where i2.id in (select (l->>'invoice_item_id')::uuid from jsonb_array_elements(p_lines) l))
       group by ii.product_id
    ) x
    where x.returned + coalesce((
      select sum(m.quantity) from public.stock_movements m
       where m.org_id = v_org_id and m.product_id = x.product_id
         and m.reference_type = 'return' and m.reference_id is null
         and m.created_at >= date_trunc('day', v_invoice.created_at)
         and starts_with(m.notes, 'مرتجع فاتورة ' || v_invoice.invoice_number || ' — ')
    ), 0) > x.qty
  ) then
    raise exception 'الكمية المطلوبة أكبر من المتبقي — يوجد مرتجع سابق على هذه الفاتورة';
  end if;

  if v_total_return_value > v_invoice.subtotal + 0.01 then
    raise exception 'قيمة المرتجع أكبر من المتبقي في الفاتورة';
  end if;

  -- الخصم يتوزع بنسبة ما تبقى من الإجمالي الفرعي، ثم تُحسب الضريبة على الصافي
  v_new_subtotal := v_invoice.subtotal - v_total_return_value;
  if v_new_subtotal < 0.005 then v_new_subtotal := 0; end if;
  v_new_discount := case when v_invoice.subtotal > 0
    then round(v_invoice.discount_amount * v_new_subtotal / v_invoice.subtotal, 2) else 0 end;
  v_new_tax := (v_new_subtotal - v_new_discount) * (v_invoice.tax_rate / 100);
  v_new_total := (v_new_subtotal - v_new_discount) + v_new_tax;
  -- صافي ما نقص من إجمالي الفاتورة (كشف الحساب يعتمد عليه لاستعادة القيمة الأصلية)
  v_net_value := v_invoice.total_amount - v_new_total;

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
         discount_amount = v_new_discount,
         tax_amount = v_new_tax,
         total_amount = v_new_total,
         paid_amount = v_new_paid,
         status = case when v_new_paid >= v_new_total then 'paid' when v_new_paid > 0 then 'partial'
                       when v_invoice.status = 'confirmed' then 'confirmed' else 'draft' end,
         notes = coalesce(v_invoice.notes, '') || ' | مرتجع: ' || coalesce(p_reason, 'بدون سبب محدد')
   where id = p_invoice_id;

  insert into public.invoice_returns (id, org_id, invoice_id, reason, total_amount, created_by)
  values (p_return_id, v_org_id, p_invoice_id, p_reason, v_net_value, auth.uid());

  return jsonb_build_object(
    'status', 'applied',
    'return_value', v_net_value,
    'credit_issued', case when v_refund_method = 'cash' then 0 else v_credit_amount end,
    'cash_refunded', case when v_refund_method = 'cash' then v_credit_amount else 0 end,
    'new_total_amount', v_new_total,
    'new_paid_amount', v_new_paid
  );
end;
$BODY2$;

revoke execute on function public.record_invoice_return(uuid, uuid, jsonb, text, text) from public, anon;
grant execute on function public.record_invoice_return(uuid, uuid, jsonb, text, text) to authenticated;

-- ─── 2) أوامر التصنيع ───

-- حركة مخزون لأمر تصنيع (داخلية). الرصيد لا يقل عن صفر، والحركة تسجّل التغيير الفعلي.
create or replace function public.mfg_move_stock(
  p_org uuid, p_order uuid, p_product uuid, p_delta numeric, p_cost numeric, p_note text)
returns void language plpgsql set search_path to 'public' as $$
declare v_prev numeric; v_new numeric;
begin
  if p_product is null or coalesce(p_delta, 0) = 0 then return; end if;
  insert into public.stock_levels (org_id, product_id, quantity) values (p_org, p_product, 0)
    on conflict (org_id, product_id) do nothing;
  select quantity into v_prev from public.stock_levels
   where org_id = p_org and product_id = p_product for update;
  v_new := greatest(0, v_prev + p_delta);
  if v_new = v_prev then return; end if;
  update public.stock_levels set quantity = v_new, updated_at = now()
   where org_id = p_org and product_id = p_product;
  insert into public.stock_movements
    (org_id, product_id, movement_type, quantity, unit_cost, reference_type, reference_id, notes, created_by)
  values (p_org, p_product, case when v_new > v_prev then 'in' else 'out' end, abs(v_new - v_prev),
          coalesce(p_cost, 0), 'manufacturing', p_order, p_note, auth.uid());
end $$;

-- إضافة قيمة لفاتورة المقاول (تُنشأ لو غير موجودة). ترجع id الفاتورة. (داخلية)
create or replace function public.mfg_bill_contractor(
  p_org uuid, p_invoice_id uuid, p_supplier uuid, p_order_number text, p_date date, p_title text, p_amount numeric)
returns uuid language plpgsql set search_path to 'public' as $$
declare v_inv record; v_id uuid := coalesce(p_invoice_id, gen_random_uuid()); v_no text := 'MFG-' || p_order_number;
begin
  select * into v_inv from public.invoices where id = v_id and org_id = p_org for update;
  if v_inv.id is null then
    if exists (select 1 from public.invoices where org_id = p_org and invoice_number = v_no) then
      v_no := v_no || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4);
    end if;
    insert into public.invoices (id, org_id, invoice_number, type, supplier_id, invoice_date, due_date,
      subtotal, discount_amount, tax_rate, tax_amount, total_amount, paid_amount, status, notes, created_by)
    values (v_id, p_org, v_no, 'purchase', p_supplier, p_date, p_date,
      p_amount, 0, 0, 0, p_amount, 0, 'confirmed', 'مصاريف تصنيع لأمر رقم ' || p_order_number, auth.uid());
  else
    if v_inv.status = 'cancelled' then
      raise exception 'فاتورة المقاول ملغاة — لا يمكن إضافة بنود عليها';
    end if;
    update public.invoices
       set subtotal = subtotal + p_amount, total_amount = total_amount + p_amount,
           status = case when status = 'paid' then 'partial' else status end
     where id = v_id;
  end if;
  insert into public.invoice_items (invoice_id, product_id, quantity, unit_price, discount_percent, total_price)
  values (v_id, null, 1, p_amount, 0, p_amount);
  return v_id;
end $$;

revoke execute on function public.mfg_move_stock(uuid, uuid, uuid, numeric, numeric, text) from public, anon, authenticated;
revoke execute on function public.mfg_bill_contractor(uuid, uuid, uuid, text, date, text, numeric) from public, anon, authenticated;

create or replace function public.create_manufacturing_order(p_order jsonb, p_allow_shortage boolean default false)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_org uuid := public.get_my_org_id();
  v_id uuid := (p_order->>'id')::uuid;
  v_mat uuid := (p_order->>'material_product_id')::uuid;
  v_out uuid := (p_order->>'output_product_id')::uuid;
  v_sup uuid := nullif(p_order->>'contractor_supplier_id', '')::uuid;
  v_qty numeric := (p_order->>'material_quantity_used')::numeric;
  v_outq numeric := (p_order->>'output_quantity')::numeric;
  v_date date := coalesce(nullif(p_order->>'order_date', '')::date, current_date);
  v_no text := nullif(trim(p_order->>'order_number'), '');
  v_prefix text := 'MFG-' || extract(year from current_date)::int || '-';
  v_unit numeric; v_item jsonb; v_amount numeric; v_title text; v_items jsonb := '[]'::jsonb;
  v_exp numeric := 0; v_total numeric; v_invoice uuid; v_expense uuid; v_to_contractor boolean;
  v_order public.manufacturing_orders%rowtype;
begin
  if v_org is null or not public.can_edit_any_page(array['manufacturing_orders']) then
    raise exception 'Not authorized';
  end if;
  if v_id is null then raise exception 'order id is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_org::text || ':mfg', 0));
  select * into v_order from public.manufacturing_orders where id = v_id and org_id = v_org;
  if found then return jsonb_build_object('status', 'already_applied', 'order', to_jsonb(v_order)); end if;

  if v_qty is null or v_qty <= 0 then raise exception 'كمية الخامة يجب أن تكون أكبر من صفر'; end if;
  if v_outq is null or v_outq <= 0 then raise exception 'كمية الإنتاج يجب أن تكون أكبر من صفر'; end if;
  if v_mat = v_out then raise exception 'لا يمكن أن تكون الخامة هي نفس المنتج النهائي'; end if;
  select coalesce(cost_price, 0) into v_unit from public.products where id = v_mat and org_id = v_org;
  if not found then raise exception 'الخامة غير موجودة'; end if;
  if not exists (select 1 from public.products where id = v_out and org_id = v_org) then
    raise exception 'المنتج النهائي غير موجود';
  end if;
  if v_sup is not null and not exists (select 1 from public.suppliers where id = v_sup and org_id = v_org) then
    raise exception 'الجهة المصنّعة غير موجودة';
  end if;
  if not p_allow_shortage and v_qty > coalesce(
       (select quantity from public.stock_levels where org_id = v_org and product_id = v_mat), 0) then
    raise exception 'رصيد الخامة أقل من الكمية المطلوبة';
  end if;

  if v_no is null or exists (select 1 from public.manufacturing_orders where org_id = v_org and order_number = v_no) then
    select v_prefix || lpad((coalesce(max(substring(order_number from length(v_prefix) + 1)::int), 0) + 1)::text, 3, '0')
      into v_no from public.manufacturing_orders
     where org_id = v_org and starts_with(order_number, v_prefix)
       and substring(order_number from length(v_prefix) + 1) ~ '^[0-9]+$';
  end if;

  for v_item in select value from jsonb_array_elements(coalesce(p_order->'expense_items', '[]'::jsonb)) loop
    v_amount := (v_item->>'amount')::numeric;
    v_title := trim(v_item->>'title');
    if coalesce(v_title, '') = '' or v_amount is null or v_amount <= 0 then
      raise exception 'كل بند مصاريف يحتاج اسمًا ومبلغًا أكبر من صفر';
    end if;
    v_to_contractor := v_sup is not null and coalesce((v_item->>'toContractor')::boolean, false);
    v_exp := v_exp + v_amount;
    v_item := jsonb_build_object('id', v_item->>'id', 'title', v_title, 'amount', v_amount, 'toContractor', v_to_contractor);
    if v_to_contractor then
      v_invoice := public.mfg_bill_contractor(v_org, coalesce(v_invoice, nullif(p_order->>'contractor_invoice_id','')::uuid),
                                              v_sup, v_no, v_date, v_title, v_amount);
    else
      insert into public.expenses (org_id, title, amount, expense_date, category, manufacturing_order_id, created_by)
      values (v_org, v_title || ' — أمر تصنيع ' || v_no, v_amount, v_date, 'تصنيع', v_id, auth.uid())
      returning id into v_expense;
      v_item := v_item || jsonb_build_object('expenseId', v_expense);
    end if;
    v_items := v_items || v_item;
  end loop;

  v_total := v_qty * v_unit + v_exp;
  insert into public.manufacturing_orders (id, org_id, order_number, order_date, material_product_id,
    material_quantity_used, material_unit_cost, material_cost_total, expense_items, expenses_total, total_cost,
    output_product_id, output_quantity, cost_per_unit, notes, contractor_supplier_id, contractor_invoice_id,
    costs_externally_recorded)
  values (v_id, v_org, v_no, v_date, v_mat, v_qty, v_unit, v_qty * v_unit, v_items, v_exp, v_total,
    v_out, v_outq, v_total / v_outq, coalesce(p_order->>'notes', ''), v_sup, v_invoice, true)
  returning * into v_order;

  perform public.mfg_move_stock(v_org, v_id, v_mat, -v_qty, v_unit, 'خامة أمر تصنيع ' || v_no);
  perform public.mfg_move_stock(v_org, v_id, v_out, v_outq, v_total / v_outq, 'إنتاج أمر تصنيع ' || v_no);
  update public.products set cost_price = v_total / v_outq where id = v_out and org_id = v_org;

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org, auth.uid(), 'create', 'manufacturing_orders', v_id, jsonb_build_object('label', v_no));
  return jsonb_build_object('status', 'applied', 'order', to_jsonb(v_order));
end $$;

create or replace function public.add_manufacturing_expense(p_order_id uuid, p_item jsonb)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_org uuid := public.get_my_org_id();
  v_o public.manufacturing_orders%rowtype;
  v_amount numeric := (p_item->>'amount')::numeric;
  v_title text := trim(p_item->>'title');
  v_to boolean; v_invoice uuid; v_expense uuid; v_item jsonb; v_total numeric; v_unit numeric;
begin
  if v_org is null or not public.can_edit_any_page(array['manufacturing_orders']) then
    raise exception 'Not authorized';
  end if;
  select * into v_o from public.manufacturing_orders where id = p_order_id and org_id = v_org for update;
  if not found then raise exception 'أمر التصنيع غير موجود'; end if;
  if nullif(p_item->>'id', '') is null then raise exception 'item id is required'; end if;
  if exists (select 1 from jsonb_array_elements(v_o.expense_items) e where e->>'id' = p_item->>'id') then
    return jsonb_build_object('status', 'already_applied', 'order', to_jsonb(v_o));
  end if;
  if coalesce(v_title, '') = '' or v_amount is null or v_amount <= 0 then
    raise exception 'ادخل اسم ومبلغ البند';
  end if;

  v_to := v_o.contractor_supplier_id is not null and coalesce((p_item->>'toContractor')::boolean, false);
  v_invoice := v_o.contractor_invoice_id;
  v_item := jsonb_build_object('id', p_item->>'id', 'title', v_title, 'amount', v_amount, 'toContractor', v_to);
  if v_to then
    v_invoice := public.mfg_bill_contractor(v_org, v_invoice, v_o.contractor_supplier_id,
                                            v_o.order_number, current_date, v_title, v_amount);
  else
    insert into public.expenses (org_id, title, amount, expense_date, category, manufacturing_order_id, created_by)
    values (v_org, v_title || ' — أمر تصنيع ' || v_o.order_number, v_amount, current_date, 'تصنيع', v_o.id, auth.uid())
    returning id into v_expense;
    v_item := v_item || jsonb_build_object('expenseId', v_expense);
  end if;

  v_total := v_o.total_cost + v_amount;
  v_unit := case when v_o.output_quantity > 0 then v_total / v_o.output_quantity else 0 end;
  update public.manufacturing_orders
     set expense_items = expense_items || v_item, expenses_total = expenses_total + v_amount,
         total_cost = v_total, cost_per_unit = v_unit, contractor_invoice_id = v_invoice,
         costs_externally_recorded = true
   where id = v_o.id returning * into v_o;
  update public.products set cost_price = v_unit where id = v_o.output_product_id and org_id = v_org;

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org, auth.uid(), 'update', 'manufacturing_orders', v_o.id,
          jsonb_build_object('label', v_o.order_number || ' — ' || v_title));
  return jsonb_build_object('status', 'applied', 'order', to_jsonb(v_o));
end $$;

create or replace function public.delete_manufacturing_order(p_order_id uuid, p_allow_shortage boolean default false)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_org uuid := public.get_my_org_id();
  v_o public.manufacturing_orders%rowtype;
  v_inv record; v_item jsonb; v_e record; v_m record; v_id uuid;
  v_ids uuid[]; v_unmatched int := 0; v_deleted int := 0; v_reversed int := 0; v_note text;
begin
  if v_org is null or not public.can_edit_any_page(array['manufacturing_orders']) then
    raise exception 'Not authorized';
  end if;
  select * into v_o from public.manufacturing_orders where id = p_order_id and org_id = v_org for update;
  if not found then return jsonb_build_object('status', 'already_deleted'); end if;
  v_note := 'حذف أمر تصنيع ' || coalesce(v_o.order_number, '');

  select * into v_inv from public.invoices
   where id = v_o.contractor_invoice_id and org_id = v_org and type = 'purchase' for update;
  if v_inv.id is not null and (v_inv.paid_amount > 0
       or exists (select 1 from public.payments where invoice_id = v_inv.id)
       or exists (select 1 from public.invoice_returns where invoice_id = v_inv.id)) then
    raise exception 'فاتورة المقاول عليها دفعات أو مرتجعات — عالجها من صفحة الفواتير أولاً';
  end if;

  -- المخزون: نعكس الحركات المسجلة فعليًا، وللأوامر القديمة (بلا حركات) نعكس كميات الأمر
  for v_m in
    with moves as (
      select product_id, sum(case when movement_type = 'in' then quantity else -quantity end) as net
        from public.stock_movements
       where org_id = v_org and reference_type = 'manufacturing' and reference_id = v_o.id
       group by product_id
    )
    select product_id, -net as delta from moves
    union all
    select x.pid, x.delta from (values (v_o.material_product_id, v_o.material_quantity_used),
                                       (v_o.output_product_id, -v_o.output_quantity)) x(pid, delta)
     where not exists (select 1 from moves)
    order by 1
  loop
    if v_m.delta < 0 and not p_allow_shortage and -v_m.delta > coalesce(
         (select quantity from public.stock_levels where org_id = v_org and product_id = v_m.product_id), 0) then
      raise exception 'رصيد المنتج النهائي أقل من الكمية المطلوب خصمها (اتباع منه جزء)';
    end if;
    perform public.mfg_move_stock(v_org, v_o.id, v_m.product_id, v_m.delta, 0, v_note);
  end loop;

  -- المصروفات: المرتبطة بالـ id، ثم مطابقة دقيقة للمصروفات القديمة (العنوان + المبلغ + التصنيف + التاريخ)
  select coalesce(array_agg(id), '{}') into v_ids from public.expenses
   where org_id = v_org and manufacturing_order_id = v_o.id;
  for v_item in select value from jsonb_array_elements(coalesce(v_o.expense_items, '[]'::jsonb)) loop
    if coalesce((v_item->>'toContractor')::boolean, false) or v_item ? 'expenseId'
       or not coalesce(v_o.costs_externally_recorded, false) then continue; end if;
    v_id := null;
    select id into v_id from public.expenses
     where org_id = v_org and manufacturing_order_id is null and category = 'تصنيع'
       and title = (v_item->>'title') || ' — أمر تصنيع ' || v_o.order_number
       and amount = (v_item->>'amount')::numeric
       and expense_date >= v_o.order_date and created_at >= v_o.created_at - 1
       and not (id = any(v_ids))
     order by created_at limit 1;
    -- لو فيه أمر تاني بنفس الرقم مانقدرش نحدد صاحب المصروف، فنسيبه ونبلّغ
    if v_id is null or exists (select 1 from public.manufacturing_orders
         where org_id = v_org and order_number = v_o.order_number and id <> v_o.id) then
      v_unmatched := v_unmatched + 1;
    else
      v_ids := v_ids || v_id;
    end if;
  end loop;

  for v_e in select * from public.expenses where id = any(v_ids) and org_id = v_org loop
    begin
      delete from public.expenses where id = v_e.id;
      v_deleted := v_deleted + 1;
    exception when raise_exception then
      -- داخل جلسة خزنة مقفولة: قيد عكسي بدل الحذف
      insert into public.expenses (org_id, title, amount, expense_date, category, method, notes, manufacturing_order_id, created_by)
      values (v_org, 'عكس: ' || v_e.title, -v_e.amount, current_date, v_e.category, v_e.method, v_note, v_o.id, auth.uid());
      v_reversed := v_reversed + 1;
    end;
  end loop;

  delete from public.manufacturing_orders where id = v_o.id;
  if v_inv.id is not null then
    delete from public.invoice_items where invoice_id = v_inv.id;
    delete from public.invoices where id = v_inv.id;
  end if;

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org, auth.uid(), 'delete', 'manufacturing_orders', v_o.id, jsonb_build_object('label', v_o.order_number));
  return jsonb_build_object('status', 'applied', 'invoice_id', v_inv.id, 'expenses_deleted', v_deleted,
                            'expenses_reversed', v_reversed, 'expenses_unmatched', v_unmatched);
end $$;

-- تستخدمه الواجهة لمعرفة أن الـ migration متطبقة (قبلها تعمل بالمسار القديم)
create or replace function public.returns_mfg_ready()
returns boolean language sql immutable as $$ select true $$;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in
              ('create_manufacturing_order','add_manufacturing_expense','delete_manufacturing_order','returns_mfg_ready')
  loop
    execute format('revoke execute on function %s from public, anon', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
  end loop;
end $$;

commit;
