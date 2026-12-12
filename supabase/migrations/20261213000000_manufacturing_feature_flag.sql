-- ════════════════════════════════════════════════════════════════════════════
-- مفتاح مستقل لشاشة التصنيع في feature_flags (تحكم على مستوى المنشأة)
-- ════════════════════════════════════════════════════════════════════════════
-- قبل كده: شاشة التصنيع (manufacturing_orders) كانت تابعة لمفتاح 'core' فمكانش ينفع
-- تتقفل لوحدها. دلوقتي ليها مفتاح خاص: feature_key = 'manufacturing'.
--
-- التوافق الخلفي:
--   • مفيش تغيير في هيكل الجدول (feature_key عمود text حر) ولا في الـ RLS/السياسات.
--   • أي منشأة مالهاش صف 'manufacturing' التطبيق بيعتبره مفعّل (DEFAULT_FEATURES.manufacturing = true)،
--     يعني المنشآت القديمة والجديدة بتشتغل زي ما هي حتى لو الـ migration ده ما اتشغّلش.
--   • الـ migration آمن للتشغيل أكتر من مرة (idempotent) ومبيمسحش ولا بيغيّر أي قيمة موجودة.
-- ════════════════════════════════════════════════════════════════════════════

-- 1) إضافة مفتاح manufacturing = true لكل المنشآت الحالية اللي مالهاش صف بالفعل
--    (on conflict do nothing: لو المنشأة ليها صف أصلًا بنسيبه زي ما هو).
insert into public.feature_flags (org_id, feature_key, enabled)
select o.id, 'manufacturing', true
from public.organizations o
on conflict (org_id, feature_key) do nothing;

-- 2) المنشآت الجديدة: نفس دالة التسجيل الحالية بالظبط (create_organization_and_owner)
--    مع إضافة صف manufacturing = true للمفاتيح الافتراضية. الصلاحيات (grants) والمالك
--    بيفضلوا زي ما هما لأننا بنستخدم CREATE OR REPLACE بنفس التوقيع.
CREATE OR REPLACE FUNCTION public.create_organization_and_owner(p_org_name text, p_full_name text, p_email text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org_id uuid;
begin
  if exists (select 1 from profiles where id = auth.uid()) then
    raise exception 'User already has a profile';
  end if;

  insert into organizations (name, name_ar)
  values (p_org_name, p_org_name)
  returning id into v_org_id;

  insert into profiles (id, org_id, full_name, email, role)
  values (auth.uid(), v_org_id, p_full_name, p_email, 'owner');

  insert into feature_flags (org_id, feature_key, enabled) values
    (v_org_id, 'core', true),
    (v_org_id, 'manufacturing', true),
    (v_org_id, 'hr', true),
    (v_org_id, 'cash_vouchers', true),
    (v_org_id, 'csv_import', true),
    (v_org_id, 'eta_einvoice', false),
    (v_org_id, 'reports_advanced', true);

  return v_org_id;
end;
$function$;
