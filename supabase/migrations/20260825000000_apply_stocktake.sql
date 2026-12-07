-- ============================================================
-- apply_stocktake: تطبيق الجرد على السيرفر بشكل ذرّي.
-- المشكلة القديمة: الجرد كان بيحسب الفرق من الرصيد الظاهر في الشاشة (ممكن يكون قديم) ويطبّقه
-- كـ"زيادة/نقص" — فلو حصل بيع من POS أو جهاز تاني في الأثناء كان الرصيد النهائي بيطلع غلط.
-- الحل: كل صنف بيتبعت مع الرصيد اللي المستخدم شافه (expected). السيرفر بيقفل الصف، ولو الرصيد الحقيقي
-- لسه نفس expected بيحط الرقم المعدود ويسجّل حركة الفرق؛ لو اتغيّر بيتجاهل الصنف ده ويرجّعه في conflicts
-- (من غير ما يمسح أثر البيع). كله في Transaction واحدة، وبترتيب ثابت للقفل (بدون deadlock).
-- ============================================================
create or replace function public.apply_stocktake(p_stocktake_id uuid, p_label text, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_org_id uuid := get_my_org_id();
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
  if v_org_id is null then
    raise exception 'Not authorized';
  end if;
  if p_stocktake_id is null then
    raise exception 'p_stocktake_id is required';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'stocktake must include at least one row';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_stocktake_id::text, 0));
  if exists (select 1 from stock_movements where org_id = v_org_id and reference_id = p_stocktake_id) then
    return jsonb_build_object('status', 'already_applied');
  end if;

  -- تحقق من كل الصفوف الأول (كله أو ولا حاجة)
  for v_row in select value from jsonb_array_elements(p_rows) as t(value)
  loop
    if (v_row->>'product_id') is null or (v_row->>'counted') is null or (v_row->>'expected') is null then
      raise exception 'each row needs product_id, counted and expected';
    end if;
    if (v_row->>'counted')::numeric < 0 then
      raise exception 'counted quantity cannot be negative (product %)', v_row->>'product_id';
    end if;
    if not exists (select 1 from products where id = (v_row->>'product_id')::uuid and org_id = v_org_id) then
      raise exception 'product % not found in this organization', v_row->>'product_id';
    end if;
  end loop;

  -- التطبيق بترتيب ثابت بالـ product_id عشان القفل مايعملش deadlock مع عمليات متزامنة
  for v_row in select value from jsonb_array_elements(p_rows) as t(value) order by (value->>'product_id')
  loop
    v_pid := (v_row->>'product_id')::uuid;
    v_counted := (v_row->>'counted')::numeric;
    v_expected := (v_row->>'expected')::numeric;

    insert into stock_levels (org_id, product_id, quantity)
    values (v_org_id, v_pid, 0)
    on conflict (org_id, product_id) do nothing;

    select id, quantity into v_id, v_prev
    from stock_levels where org_id = v_org_id and product_id = v_pid for update;

    if v_prev <> v_expected then
      v_conflicts := v_conflicts || jsonb_build_object('product_id', v_pid, 'expected', v_expected, 'actual', v_prev);
      continue;
    end if;

    v_diff := v_counted - v_prev;
    if v_diff = 0 then
      v_unchanged := v_unchanged + 1;
      continue;
    end if;

    select coalesce(cost_price, 0) into v_cost from products where id = v_pid;

    update stock_levels set quantity = v_counted, updated_at = now() where id = v_id;

    insert into stock_movements (org_id, product_id, movement_type, quantity, unit_cost, reference_type, reference_id, notes, created_by)
    values (
      v_org_id, v_pid, case when v_diff > 0 then 'in' else 'out' end, abs(v_diff), v_cost,
      'adjustment', p_stocktake_id,
      coalesce(p_label, 'جرد') || ' — الرصيد الدفتري ' || v_prev || ' والفعلي ' || v_counted,
      auth.uid()
    );
    v_applied := v_applied + 1;
  end loop;

  insert into activity_log (org_id, user_id, action, table_name, record_id, details)
  values (v_org_id, auth.uid(), 'create', 'stocktake', p_stocktake_id,
          jsonb_build_object('label', 'جرد مخزون: ' || coalesce(p_label, ''), 'applied', v_applied,
                             'unchanged', v_unchanged, 'conflicts', jsonb_array_length(v_conflicts)));

  return jsonb_build_object('status', 'applied', 'applied', v_applied, 'unchanged', v_unchanged, 'conflicts', v_conflicts);
end;
$$;

revoke execute on function public.apply_stocktake(uuid, text, jsonb) from public;
grant execute on function public.apply_stocktake(uuid, text, jsonb) to authenticated;
