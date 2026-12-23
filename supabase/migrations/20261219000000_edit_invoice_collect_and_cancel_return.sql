-- ============================================================
-- 1) update_invoice_with_effects: تحصيل فرق الزيادة وقت التعديل (p_collect_amount / p_collect_method)
--    حتى يمكن رفع إجمالي فاتورة «عميل نقدي» مع سداد الفرق في نفس المعاملة (دفعة حقيقية على الفاتورة).
--    الاستدعاءات القديمة (بدون المعاملين الجديدين) تعمل كما هي.
-- 2) cancel_invoice_return: إلغاء مرتجع (تعديل المرتجع = إلغاء ثم تسجيل جديد) — owner/admin فقط.
--    يعكس المخزون وبنود الفاتورة وإجمالياتها، ولا يلمس سندات الرد النقدي ولا الدفعات (الدفاتر النقدية سليمة).
-- idempotent — آمن لإعادة التشغيل.
-- ============================================================
begin;

drop function if exists public.update_invoice_with_effects(uuid, uuid, uuid, date, date, numeric, numeric, text, jsonb, timestamptz);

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
  p_expected_updated_at timestamptz default null,
  p_collect_amount numeric default 0,
  p_collect_method text default 'cash'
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
  v_collect numeric := 0;
  v_method text := lower(coalesce(nullif(trim(p_collect_method), ''), 'cash'));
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

  -- تحصيل فرق الزيادة وقت التعديل (مهم للعميل النقدي): دفعة حقيقية على الفاتورة في نفس المعاملة
  if coalesce(p_collect_amount, 0) > 0.009 then
    if v_method not in ('cash','vodafone_cash','instapay','bank_transfer','check','other') then
      raise exception 'طريقة دفع غير مدعومة: %', p_collect_method;
    end if;
    v_collect := round(least(p_collect_amount, greatest(v_total - v_new_paid, 0)), 2);
    v_new_paid := v_new_paid + v_collect;
  end if;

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

  if v_collect > 0.009 then
    insert into public.payments (id, org_id, invoice_id, amount, payment_date, method, reference_number, notes, party_type, party_id, idempotency_key, created_by)
    values (gen_random_uuid(), v_org_id, p_invoice_id, v_collect, current_date, v_method, '',
            'تحصيل فرق تعديل الفاتورة ' || v_inv.invoice_number,
            case when v_inv.type = 'sale' then 'client' else 'supplier' end,
            case when v_inv.type = 'sale' then p_client_id else p_supplier_id end,
            gen_random_uuid(), auth.uid());
  end if;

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

  return jsonb_build_object('status', 'updated', 'invoice', to_jsonb(v_updated), 'items', v_items_result, 'collected', v_collect);
end;
$BODY3$;

create or replace function public.cancel_invoice_return(p_return_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $BODY4$
declare
  v_org_id uuid := public.get_my_org_id();
  v_ret record; v_inv record; v_item record; v_mv record;
  v_returns_count int; v_left numeric; v_take numeric;
  v_restore jsonb := '{}'::jsonb;
  v_gross numeric := 0; v_items_sub numeric := 0; v_k numeric;
  v_new_sub numeric; v_new_total numeric; v_new_disc numeric; v_new_tax numeric; v_new_paid numeric;
  v_cur numeric; v_delta numeric; v_restored numeric;
  v_cash_refund numeric := 0; v_credit numeric := 0;
begin
  if v_org_id is null or not public.is_admin_or_owner() or not public.can_edit_any_page(array['pos','invoices']) then
    raise exception 'Not authorized';
  end if;
  if p_return_id is null then
    raise exception 'p_return_id is required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_return_id::text, 1));

  select * into v_ret from public.invoice_returns where id = p_return_id and org_id = v_org_id for update;
  if v_ret.id is null then
    return jsonb_build_object('status', 'already_cancelled');
  end if;

  select * into v_inv from public.invoices where id = v_ret.invoice_id and org_id = v_org_id for update;
  if v_inv.id is null then raise exception 'الفاتورة غير موجودة'; end if;
  if v_inv.status = 'cancelled' then raise exception 'لا يمكن إلغاء مرتجع على فاتورة ملغاة'; end if;

  select count(*) into v_returns_count from public.invoice_returns where invoice_id = v_inv.id;

  -- 1) توزيع كميات المرتجع على بنود الفاتورة (الحركات تعرف المنتج لا البند)
  for v_mv in
    select product_id, sum(quantity) as qty from public.stock_movements
     where org_id = v_org_id and reference_type = 'return' and reference_id = p_return_id and product_id is not null
     group by product_id
  loop
    v_left := v_mv.qty;
    for v_item in
      select id, returned_quantity from public.invoice_items
       where invoice_id = v_inv.id and product_id = v_mv.product_id and returned_quantity > 0
       order by id
    loop
      exit when v_left <= 0;
      v_take := least(v_item.returned_quantity - coalesce((v_restore->>(v_item.id::text))::numeric, 0), v_left);
      continue when v_take <= 0;
      v_restore := v_restore || jsonb_build_object(v_item.id::text, coalesce((v_restore->>(v_item.id::text))::numeric, 0) + v_take);
      v_left := v_left - v_take;
    end loop;
    if v_left > 0.0001 then
      raise exception 'تعذّر تحديد بنود هذا المرتجع — لا يمكن إلغاؤه تلقائيًا';
    end if;
  end loop;

  -- بنود الخدمات (بلا منتج/مخزون): لا تُنسب لمرتجع بعينه إلا لو كان الوحيد على الفاتورة
  for v_item in
    select id, returned_quantity from public.invoice_items
     where invoice_id = v_inv.id and product_id is null and returned_quantity > 0
  loop
    if v_returns_count > 1 then
      raise exception 'على الفاتورة مرتجعات أخرى لبنود خدمات — لا يمكن إلغاء هذا المرتجع تلقائيًا';
    end if;
    v_restore := v_restore || jsonb_build_object(v_item.id::text, v_item.returned_quantity);
  end loop;

  if v_restore = '{}'::jsonb then
    raise exception 'لا توجد بنود مرتبطة بهذا المرتجع — لا يمكن إلغاؤه تلقائيًا';
  end if;

  -- 2) القيم: الإجمالي الفرعي من البنود، ويُتحقق منه بالقيمة المسجلة للمرتجع قبل أي تعديل
  for v_item in select * from public.invoice_items where invoice_id = v_inv.id
  loop
    v_restored := coalesce((v_restore->>(v_item.id::text))::numeric, 0);
    v_gross := v_gross + v_restored * v_item.unit_price * (1 - v_item.discount_percent / 100);
    v_items_sub := v_items_sub + (v_item.quantity - (v_item.returned_quantity - v_restored)) * v_item.unit_price * (1 - v_item.discount_percent / 100);
  end loop;

  v_new_sub := v_inv.subtotal + v_gross;
  if abs(v_items_sub - v_new_sub) > 0.1 then
    raise exception 'إجمالي البنود لا يطابق الفاتورة — لا يمكن إلغاء المرتجع تلقائيًا';
  end if;
  if v_inv.subtotal > 0.005 then
    v_k := v_inv.total_amount / v_inv.subtotal;
    if abs(v_gross * v_k - v_ret.total_amount) > 0.1 then
      raise exception 'قيمة المرتجع المحسوبة لا تطابق المسجلة — لا يمكن إلغاؤه تلقائيًا';
    end if;
  end if;

  v_new_total := v_inv.total_amount + v_ret.total_amount;
  v_new_disc := round(v_new_sub - v_new_total / (1 + v_inv.tax_rate / 100), 2);
  if v_new_disc < 0 then v_new_disc := 0; end if;
  if v_new_disc > v_new_sub then v_new_disc := v_new_sub; end if;
  v_new_tax := v_new_total - (v_new_sub - v_new_disc);

  -- 3) المخزون: عكس حركات المرتجع
  for v_mv in
    select product_id, sum(quantity) as qty from public.stock_movements
     where org_id = v_org_id and reference_type = 'return' and reference_id = p_return_id and product_id is not null
     group by product_id
  loop
    v_delta := case when v_inv.type = 'sale' then -v_mv.qty else v_mv.qty end;
    insert into public.stock_levels (org_id, product_id, quantity) values (v_org_id, v_mv.product_id, 0)
    on conflict (org_id, product_id) do nothing;
    select quantity into v_cur from public.stock_levels
     where org_id = v_org_id and product_id = v_mv.product_id for update;
    update public.stock_levels set quantity = greatest(0, v_cur + v_delta), updated_at = now()
     where org_id = v_org_id and product_id = v_mv.product_id;
    insert into public.stock_movements (org_id, product_id, movement_type, quantity, notes, reference_type, reference_id, created_by)
    values (v_org_id, v_mv.product_id, case when v_delta < 0 then 'out' else 'in' end, v_mv.qty,
            'إلغاء مرتجع فاتورة ' || v_inv.invoice_number, 'return_cancel', p_return_id, auth.uid());
  end loop;

  -- 4) بنود الفاتورة وإجمالياتها (المدفوع وسندات الرد النقدي والدفعات كما هي — لا حذف في الدفاتر النقدية)
  for v_item in select * from public.invoice_items where invoice_id = v_inv.id
  loop
    v_restored := coalesce((v_restore->>(v_item.id::text))::numeric, 0);
    if v_restored > 0 then
      update public.invoice_items set returned_quantity = returned_quantity - v_restored where id = v_item.id;
    end if;
  end loop;

  v_new_paid := v_inv.paid_amount;
  update public.invoices
     set subtotal = v_new_sub, discount_amount = v_new_disc, tax_amount = v_new_tax,
         total_amount = v_new_total,
         status = public._invoice_status_for(v_new_total, v_new_paid, v_inv.status),
         notes = coalesce(v_inv.notes, '') || ' | إلغاء مرتجع'
   where id = v_inv.id;

  select coalesce(sum(amount), 0) into v_cash_refund from public.cash_vouchers
   where org_id = v_org_id and notes = 'رد نقدي من الخزنة — مرتجع ' || p_return_id::text;
  select coalesce(sum(amount), 0) into v_credit from public.payments
   where org_id = v_org_id and idempotency_key = md5(p_return_id::text || ':credit')::uuid;

  delete from public.invoice_returns where id = p_return_id;

  insert into public.activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org_id, auth.uid(), 'delete', 'invoice_returns', p_return_id, jsonb_build_object(
    'label', 'إلغاء مرتجع فاتورة ' || v_inv.invoice_number || ' بقيمة ' || v_ret.total_amount));

  return jsonb_build_object('status', 'cancelled', 'invoice_id', v_inv.id,
    'return_value', v_ret.total_amount, 'new_total_amount', v_new_total,
    'cash_refund_outstanding', v_cash_refund, 'credit_outstanding', v_credit);
end;
$BODY4$;

create or replace function public.edit_return_ready()
returns boolean language sql stable set search_path to 'public' as $$ select true $$;

do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('update_invoice_with_effects', 'cancel_invoice_return', 'edit_return_ready')
  loop
    execute format('revoke execute on function %s from public', r.sig);
    execute format('revoke execute on function %s from anon', r.sig);
    execute format('grant execute on function %s to authenticated', r.sig);
  end loop;
end $$;

commit;
