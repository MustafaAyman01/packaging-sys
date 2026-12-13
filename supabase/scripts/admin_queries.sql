-- ════════════════════════════════════════════════════════════════════════════
-- استعلامات إدارية جاهزة (Supabase SQL Editor) — مرجع للعمليات اليومية
-- ════════════════════════════════════════════════════════════════════════════
-- ⚠️ مهم جدًا:
--   • الملف ده "قائمة استعلامات" مش سكريبت واحد. ما تشغّلوش كله مرة واحدة!
--     حدّد (Select) الاستعلام اللي محتاجه بس واضغط Run. (Supabase بينفّذ المحدّد فقط.)
--   • الأسماء كلها مأخوذة من supabase/migrations (الجداول: organizations, profiles,
--     feature_flags, invites, activity_log, ...). مفيش أي تعديل في كود التطبيق ولا في
--     هيكل قاعدة البيانات — الملف مجرد استعلامات تشغّلها بإيدك.
--   • الاستعلامات اللي بتكتب (INSERT/UPDATE) فيها قيم بين أقواس زاوية، زي  '<ORG_ID>'.
--     استبدل القيمة بالقيمة الحقيقية (بين علامتي التنصيص). لو نسيت تستبدل، الاستعلام
--     بيفشل أو بيرجّع صفر صفوف (محميّ ضد التشغيل بالغلط).
--   • الـ SQL Editor بيشتغل بصلاحية postgres (بيتخطى RLS)، و auth.uid() فيه = NULL،
--     عشان كده التريجر prevent_self_privilege_escalation ما بيمنعش التعديلات الإدارية هنا.
--   • مفتاح manufacturing (التصنيع) محتاج تشغيل migration واحد مرة واحدة:
--     supabase/migrations/20261213000000_manufacturing_feature_flag.sql
--   • الصلاحيات: أدوار المستخدمين المسموحة (profiles.role):
--       owner | admin | accountant | sales | warehouse | staff
--
--   • بعد migration 20261214000000: trial_ends_at و feature_flags لا يعدّلهما إلا المشغّل (هنا) أو service_role،
--     و create_organization_and_owner مسحوبة من المستخدمين — أنشئ المنشآت بـ A1 ثم B2.
--
-- الفهرس:
--   A) المنشآت            : A1 إضافة منشأة + معرّفها | A2 البحث عن معرّف | A3 تعديل بياناتها
--   B) المستخدمين         : B1 حسابات بدون منشأة | B2 ربط حساب بمنشأة | B3 كود دعوة
--                           B4 نقل مستخدم لمنشأة تانية | B5 تغيير الدور | B6 إيقاف/تفعيل
--                           B7 صلاحيات الشاشات (allowed_pages) | B8 البحث عن مستخدم
--   C) التابات/الوحدات    : C1 عرض | C2 تفعيل/إخفاء | C3 عدة تابات | C4 تاب لمستخدم واحد
--   D) الفحص والإيقاف     : D1 ملخص كل المنشآت | D2 فحص منشأة | D3 مستخدمي المنشأة
--                           D4 إيقاف منشأة | D5 إعادة تفعيل | D6 تمديد/إلغاء فترة التجربة
--   E) استعلامات إضافية   : E1 آخر نشاط | E2 تجارب قربت تخلص | E3 دعوات قديمة | E4 فحوصات سلامة
-- ════════════════════════════════════════════════════════════════════════════


-- ████████████████████████████████  A) المنشآت  ████████████████████████████████

-- ── A1) إضافة منشأة جديدة + تفعيل التابات الافتراضية + استرجاع معرّفها ─────────
-- غيّر:  '<اسم المنشأة>'  → اسم المنشأة (بيتحفظ في name و name_ar زي التطبيق بالظبط).
--        null::int         → عدد أيام فترة التجربة (مثلاً 14::int)، أو سيبه null = بدون انتهاء.
-- الاستعلام بيرجّع org_id — انسخه واستخدمه في B2/B3 تحت.
-- التابات الافتراضية نفس create_organization_and_owner (بعد migration 20261213000000):
-- core/manufacturing/hr/cash_vouchers/csv_import/reports_advanced = مفعّلة، و eta_einvoice = مقفولة.
with p(org_name, trial_days) as (
  values ('<اسم المنشأة>', null::int)
),
new_org as (
  insert into public.organizations (name, name_ar, trial_ends_at)
  select org_name, org_name,
         case when trial_days is null then null else now() + make_interval(days => trial_days) end
  from p
  where org_name not like '<%'                       -- حماية: ما بيضيفش لو ما غيّرتش الاسم
  returning id, name, trial_ends_at
),
flags as (
  insert into public.feature_flags (org_id, feature_key, enabled)
  select n.id, f.k, f.e
  from new_org n
  cross join (values ('core', true), ('manufacturing', true), ('hr', true), ('cash_vouchers', true),
                     ('csv_import', true), ('eta_einvoice', false), ('reports_advanced', true)) as f(k, e)
  returning org_id
)
select n.id as org_id, n.name, n.trial_ends_at, (select count(*) from flags) as flags_created
from new_org n;

-- ── A2) البحث عن معرّف (id) منشأة بالاسم ───────────────────────────────────────
-- غيّر:  '%جزء من الاسم%'
select id as org_id, name, name_ar, created_at, trial_ends_at
from public.organizations
where name ilike '%جزء من الاسم%' or name_ar ilike '%جزء من الاسم%'
order by created_at desc;

-- ── A3) تعديل بيانات المنشأة (الاسم/الهاتف/العنوان/الرقم الضريبي/واتساب) ───────────
-- غيّر:  '<ORG_ID>'  ، وعدّل القيم اللي عايز تغيّرها فقط (امسح السطور اللي مش محتاجها).
--        الأعمدة show_*_on_invoice بتتحكم في ظهور البيان على الفاتورة المطبوعة.
update public.organizations
set name           = 'اسم جديد',
    name_ar        = 'اسم جديد',
    phone          = '01000000000',
    whatsapp_phone = '01000000000',
    address        = 'العنوان',
    tax_number     = '000-000-000',
    show_phone_on_invoice = true
where id = '<ORG_ID>'::uuid
returning id, name, phone, address, tax_number;


-- ███████████████████████████████  B) المستخدمين  ███████████████████████████████
-- الحساب (auth.users) بيتعمل الأول، وبعدها صف في public.profiles بيربطه بالمنشأة.
-- طرق إنشاء الحساب:  (1) من التطبيق: الإعدادات ← إضافة مستخدم (بتنادي Edge Function create-user)
--   (2) من لوحة Supabase: Authentication ← Users ← Add user (فعّل Auto Confirm)
--   (3) كود دعوة (B3): المستخدم بيفتح الرابط  ?invite=1  ويسجّل بالكود.
-- ملحوظة: تغيير/إعادة ضبط كلمة المرور بيتم من Authentication ← Users (مش بـ SQL).

-- ── B1) حسابات موجودة في Auth لكن من غير منشأة (لسه ما اتربطتش) ───────────────────
select u.id as user_id, u.email, u.created_at, u.last_sign_in_at
from auth.users u
left join public.profiles p on p.id = u.id
where p.id is null
order by u.created_at desc;

-- ── B2) ربط حساب موجود بمنشأة (إنشاء profile) ─────────────────────────────────
-- غيّر:  '<ORG_ID>'  (من A1/A2) ، '<email>' (نفس إيميل الحساب في Auth) ، الاسم ، الدور.
-- الدور: owner | admin | accountant | sales | warehouse | staff
-- لازم المستخدم يكون معمول له حساب في Auth الأول (B1). profiles.email لازم يطابق إيميل الحساب.
insert into public.profiles (id, org_id, full_name, email, role, is_active)
select u.id, '<ORG_ID>'::uuid, 'الاسم الكامل', u.email, 'staff', true
from auth.users u
where lower(u.email) = lower('<email>')
returning id as user_id, org_id, full_name, email, role, is_active;

-- ── B3) كود دعوة لمنشأة (المستخدم يسجّل بنفسه بالكود) ───────────────────────────
-- غيّر:  '<ORG_ID>' ، '<email>' ، الدور. الكود (8 حروف) بيتولّد تلقائيًا ويتعرض في النتيجة.
-- الكود يُستخدم مرة واحدة (invites.used)، والمستخدم بيفتح  <رابط-التطبيق>/?invite=1
insert into public.invites (org_id, email, role)
values ('<ORG_ID>'::uuid, '<email>', 'staff')
returning id, org_id, email, role, code, used, created_at;

-- عرض أكواد الدعوة الخاصة بمنشأة (غيّر '<ORG_ID>')
select code, email, role, used, created_at
from public.invites
where org_id = '<ORG_ID>'::uuid
order by created_at desc;

-- إلغاء كود دعوة لسه ما اتستخدمش (غيّر '<CODE>')
delete from public.invites where code = '<CODE>' and used = false returning id, email, code;

-- ── B4) نقل مستخدم من منشأة لمنشأة تانية ───────────────────────────────────────
-- غيّر:  '<USER_ID>' (من B8) ، '<NEW_ORG_ID>'.
-- تنبيه: الصلاحيات المخصصة (allowed_pages) بتتصفّر عشان تنفع مع المنشأة الجديدة (دور افتراضي).
--        ومستخدم دوره owner ما يتنقلش إلا لو إنت متأكد (المنشأة القديمة هتفضل من غير مالك).
update public.profiles
set org_id = '<NEW_ORG_ID>'::uuid, allowed_pages = null
where id = '<USER_ID>'::uuid
returning id, full_name, email, org_id, role;

-- ── B5) تغيير دور مستخدم ─────────────────────────────────────────────────────
-- غيّر:  '<USER_ID>' ، الدور الجديد: owner | admin | accountant | sales | warehouse | staff
update public.profiles
set role = 'accountant'
where id = '<USER_ID>'::uuid
returning id, full_name, email, role;

-- ── B6) إيقاف / إعادة تفعيل مستخدم (is_active) ─────────────────────────────────
-- المستخدم الموقوف بيظهر له "لا يوجد صلاحية" ومبيشوفش بيانات (get_my_org_id بيرجّع null).
-- غيّر:  '<USER_ID>'.  (false = إيقاف ، true = إعادة تفعيل)
update public.profiles
set is_active = false
where id = '<USER_ID>'::uuid
returning id, full_name, email, role, is_active;

-- ── B7) صلاحيات الشاشات للمستخدم (profiles.allowed_pages — jsonb) ───────────────
-- الأشكال المدعومة في التطبيق:
--   null                              → صلاحيات الدور الافتراضية
--   {"pos":"edit","reports":"view"}   → أي شاشة غير مذكورة = ممنوعة (none)
--   ["pos","invoices"]                → الشكل القديم (الشاشات المذكورة = edit)
-- مستويات الشاشة: none | view | edit — والمالك (owner) مبيتقفلش عليه أبدًا.
-- معرّفات الشاشات: dashboard, pos, invoices, clients, products, stock, manufacturing_orders,
--   suppliers, payments, cash_vouchers, cash_register, expenses, hr, csv_import, reports,
--   activity_log, settings

-- (أ) رجوع المستخدم للصلاحيات الافتراضية لدوره (غيّر '<USER_ID>')
update public.profiles set allowed_pages = null
where id = '<USER_ID>'::uuid
returning id, full_name, role, allowed_pages;

-- (ب) تحديد صلاحيات مخصصة كاملة (عدّل القائمة؛ اللي مش مذكور = ممنوع)
update public.profiles
set allowed_pages = '{"pos":"edit","invoices":"edit","clients":"view","products":"view"}'::jsonb
where id = '<USER_ID>'::uuid
returning id, full_name, role, allowed_pages;

-- ── B8) البحث عن مستخدم (بالإيميل أو الاسم) مع منشأته وآخر دخول ───────────────────
-- غيّر:  '%جزء من الإيميل أو الاسم%'
select p.id as user_id, p.full_name, p.email, p.role, p.is_active, p.allowed_pages,
       o.id as org_id, o.name as org_name, u.last_sign_in_at
from public.profiles p
join public.organizations o on o.id = p.org_id
left join auth.users u on u.id = p.id
where p.email ilike '%جزء من الإيميل أو الاسم%' or p.full_name ilike '%جزء من الإيميل أو الاسم%'
order by o.name, p.full_name;


-- ████████████████████████  C) تابات / وحدات المنشأة  ████████████████████████
-- التحكم على مستوى المنشأة بيتم من جدول public.feature_flags (org_id, feature_key, enabled)
-- ومفتاح الـ feature بيقفل/يفتح الشاشات التالية في القائمة الجانبية:
--   core             → كل الشاشات الأساسية: dashboard, pos, invoices, clients, products, stock,
--                      suppliers, payments, cash_register, expenses, activity_log, settings
--                      ⚠️ لا تقفله (بيقفل التطبيق كله تقريبًا)
--   manufacturing    → شاشة التصنيع (manufacturing_orders) — مفتاح مستقل (migration 20261213000000)
--   hr               → شاشة الموارد البشرية (hr)
--   cash_vouchers    → سندات القبض/الصرف (cash_vouchers)
--   csv_import       → استيراد CSV (csv_import)
--   reports_advanced → التقارير (reports)
--   eta_einvoice     → الفاتورة الإلكترونية (مقفولة افتراضيًا)
-- ملحوظة: قفل manufacturing بيخفي الشاشة واختصاراتها في لوحة التحكم فقط؛ بيانات أوامر التصنيع
--    وحسابات المخزون والتقارير ما بتتأثرش. وللتحكم في مستخدم واحد بس استخدم C4 (allowed_pages).
-- أي مفتاح مالوش صف في feature_flags بياخد القيمة الافتراضية من التطبيق (core/hr/... = مفعّل).
-- التغيير بيظهر للمستخدمين بعد إعادة تحميل الصفحة/تسجيل دخول جديد.

-- ── C1) عرض حالة التابات لمنشأة (مع القيمة الافتراضية للمفاتيح اللي ملهاش صف) ───────
-- غيّر:  '<ORG_ID>'
select k.feature_key,
       coalesce(f.enabled, k.default_enabled) as enabled,
       (f.id is null) as using_app_default
from (values ('core', true), ('manufacturing', true), ('hr', true), ('cash_vouchers', true),
             ('csv_import', true), ('reports_advanced', true), ('eta_einvoice', false))
     as k(feature_key, default_enabled)
left join public.feature_flags f
       on f.org_id = '<ORG_ID>'::uuid and f.feature_key = k.feature_key
order by k.feature_key;

-- ── C2) تفعيل أو إخفاء تاب واحد لمنشأة (Upsert) ─────────────────────────────────
-- غيّر:  '<ORG_ID>' ، 'manufacturing' (المفتاح: core/manufacturing/hr/cash_vouchers/csv_import/
--        reports_advanced/eta_einvoice) ، true/false.  مثال هنا: إخفاء شاشة التصنيع للمنشأة.
insert into public.feature_flags (org_id, feature_key, enabled)
values ('<ORG_ID>'::uuid, 'manufacturing', false)
on conflict (org_id, feature_key)
do update set enabled = excluded.enabled, updated_at = now()
returning org_id, feature_key, enabled;

-- ── C3) ضبط أكتر من تاب مرة واحدة لمنشأة ────────────────────────────────────────
-- غيّر:  '<ORG_ID>' (في السطر الأول فقط) وقيم true/false.
with p(org_id) as (select '<ORG_ID>'::uuid)
insert into public.feature_flags (org_id, feature_key, enabled)
select p.org_id, v.k, v.e
from p
cross join (values ('manufacturing', true), ('hr', true), ('cash_vouchers', true), ('csv_import', false),
                   ('reports_advanced', true), ('eta_einvoice', false)) as v(k, e)
on conflict (org_id, feature_key)
do update set enabled = excluded.enabled, updated_at = now()
returning org_id, feature_key, enabled;

-- ── C4) إخفاء/إظهار شاشة (مثل التصنيع) لمستخدم واحد فقط — عبر allowed_pages ──────────
-- (لمنشأة كاملة استخدم C2 بدل ده)
-- غيّر:  '<USER_ID>' ، اسم الشاشة (manufacturing_orders) ، المستوى (none/view/edit).
-- ⚠️ لو allowed_pages = null (صلاحيات الدور الافتراضية) إضافة شاشة واحدة بتحوّله لقائمة مخصصة
--    وباقي الشاشات تتمنع — ابدأ بـ (أ) تحت اللي بيبني القائمة من شاشات الدور أولًا.

-- (أ) تحويل مستخدم من الافتراضي لقائمة مخصصة "كل شاشات دوره" ثم استبعاد التصنيع
--     (الشاشات المناسبة للدور 'warehouse' هنا كمثال — لو دوره مختلف عدّل القائمة)
update public.profiles
set allowed_pages = (
      '{"pos":"edit","invoices":"edit","products":"edit","stock":"edit","suppliers":"edit","settings":"edit"}'::jsonb
    ) - 'manufacturing_orders'
where id = '<USER_ID>'::uuid and allowed_pages is null
returning id, full_name, role, allowed_pages;

-- (ب) مستخدم عنده قائمة مخصصة بالفعل: استبعاد شاشة التصنيع
update public.profiles
set allowed_pages = allowed_pages - 'manufacturing_orders'
where id = '<USER_ID>'::uuid and jsonb_typeof(allowed_pages) = 'object'
returning id, full_name, allowed_pages;

-- (ج) مستخدم عنده قائمة مخصصة: إعطاؤه شاشة بمستوى معين (view = مشاهدة فقط)
update public.profiles
set allowed_pages = jsonb_set(allowed_pages, '{manufacturing_orders}', '"view"')
where id = '<USER_ID>'::uuid and jsonb_typeof(allowed_pages) = 'object'
returning id, full_name, allowed_pages;


-- ████████████████████████  D) الفحص والإيقاف / التفعيل  ████████████████████████

-- ── D1) ملخص سريع لكل المنشآت (مستخدمين، فترة التجربة، حالة الاشتراك) ──────────────
select o.id as org_id, o.name, o.created_at, o.trial_ends_at,
       case when o.trial_ends_at is null then 'بدون انتهاء'
            when o.trial_ends_at < now()  then 'منتهية'
            else 'سارية' end as trial_status,
       count(p.id)                                  as users_total,
       count(p.id) filter (where p.is_active)       as users_active
from public.organizations o
left join public.profiles p on p.org_id = o.id
group by o.id
order by o.created_at desc;

-- ── D2) فحص منشأة واحدة: بياناتها + تاباتها + حجم البيانات ───────────────────────
-- غيّر:  '<ORG_ID>' (في السطر الأول فقط).
with p(org_id) as (select '<ORG_ID>'::uuid)
select o.id, o.name, o.name_ar, o.phone, o.address, o.tax_number, o.created_at, o.trial_ends_at,
       (select jsonb_object_agg(f.feature_key, f.enabled) from public.feature_flags f where f.org_id = o.id) as features,
       (select count(*) from public.profiles  x where x.org_id = o.id)                         as users,
       (select count(*) from public.products  x where x.org_id = o.id)                         as products,
       (select count(*) from public.clients   x where x.org_id = o.id)                         as clients,
       (select count(*) from public.suppliers x where x.org_id = o.id)                         as suppliers,
       (select count(*) from public.invoices  x where x.org_id = o.id)                         as invoices,
       (select count(*) from public.cash_sessions x where x.org_id = o.id and x.status = 'open') as open_cash_sessions
from public.organizations o
join p on p.org_id = o.id;

-- ── D3) مستخدمو منشأة (الدور، الحالة، الصلاحيات، آخر دخول) ───────────────────────
-- غيّر:  '<ORG_ID>'
select p.id as user_id, p.full_name, p.email, p.role, p.is_active,
       p.allowed_pages is not null as has_custom_pages, p.allowed_pages,
       u.last_sign_in_at
from public.profiles p
left join auth.users u on u.id = p.id
where p.org_id = '<ORG_ID>'::uuid
order by (p.role = 'owner') desc, p.full_name;

-- ── D4) إيقاف منشأة ─────────────────────────────────────────────────────────────
-- ⚠️ جدول organizations مفيهوش عمود is_active/suspended في المخطط الحالي.
--    المتاح فعليًا طريقتين:
--   (أ) إيقاف فعلي مفروض من قاعدة البيانات (الموصى به): تعطيل كل مستخدمي المنشأة.
--       get_my_org_id()/get_my_role() بترجّع null للموقوف، فالـ RLS بيمنعه من أي بيانات،
--       والتطبيق بيعرض له "الحساب معطّل". غيّر '<ORG_ID>'.
--       ⚠️ ده بيعطّل كل المستخدمين حتى اللي كانوا موقوفين قبل كده — شغّل D3 الأول وسجّل مين كان موقوف.
update public.profiles
set is_active = false
where org_id = '<ORG_ID>'::uuid
returning id, full_name, email, role, is_active;

--   (ب) إنهاء فترة التجربة (بيظهر "انتهت التجربة" في شاشة التطبيق) — ⚠️ فحص انتهاء
--       التجربة بيتم في واجهة التطبيق فقط (AppRoot) مش على مستوى قاعدة البيانات، يعني ده
--       "قفل واجهة" وليس منع حقيقي للوصول للبيانات. للإيقاف الحقيقي استخدم (أ).
update public.organizations
set trial_ends_at = now() - interval '1 second'
where id = '<ORG_ID>'::uuid
returning id, name, trial_ends_at;

-- ── D5) إعادة تفعيل منشأة ───────────────────────────────────────────────────────
-- (أ) تفعيل كل المستخدمين (لو كنت أوقفتهم بـ D4-أ). لو في ناس كانوا موقوفين قبلها
--     فعّل المطلوبين فقط بـ B6 بدل ده.
update public.profiles
set is_active = true
where org_id = '<ORG_ID>'::uuid
returning id, full_name, email, role, is_active;

-- (ب) رفع قفل التجربة: بدون انتهاء (null)، أو لحد تاريخ (مثلاً بعد 30 يوم)
update public.organizations
set trial_ends_at = null            -- أو:  now() + interval '30 days'
where id = '<ORG_ID>'::uuid
returning id, name, trial_ends_at;

-- ── D6) تمديد فترة التجربة بعدد أيام من النهارده ─────────────────────────────────
-- غيّر:  '<ORG_ID>' ، 14 (عدد الأيام).
update public.organizations
set trial_ends_at = now() + make_interval(days => 14)
where id = '<ORG_ID>'::uuid
returning id, name, trial_ends_at;


-- ███████████████████████████  E) استعلامات إضافية  ███████████████████████████
-- (كلها قراءة فقط)

-- ── E1) آخر العمليات المسجّلة في سجل النشاط لمنشأة ──────────────────────────────
-- غيّر:  '<ORG_ID>' ، والحد (50).
select a.created_at, p.full_name as user_name, a.action, a.table_name, a.record_id, a.details
from public.activity_log a
left join public.profiles p on p.id = a.user_id
where a.org_id = '<ORG_ID>'::uuid
order by a.created_at desc
limit 50;

-- ── E2) منشآت فترة تجربتها بتخلص خلال 14 يوم (أو خلصت) ───────────────────────────
select id as org_id, name, trial_ends_at, trial_ends_at - now() as remaining
from public.organizations
where trial_ends_at is not null and trial_ends_at < now() + interval '14 days'
order by trial_ends_at;

-- ── E3) أكواد دعوة قديمة ما اتستخدمتش (أكتر من 14 يوم) ───────────────────────────
select i.code, i.email, i.role, i.created_at, o.name as org_name
from public.invites i
join public.organizations o on o.id = i.org_id
where i.used = false and i.created_at < now() - interval '14 days'
order by i.created_at;

-- ── E4) فحوصات سلامة سريعة للحسابات والمنشآت ────────────────────────────────────
-- (1) منشآت من غير مالك (owner) نشط
select o.id as org_id, o.name
from public.organizations o
where not exists (select 1 from public.profiles p
                  where p.org_id = o.id and p.role = 'owner' and p.is_active);

-- (2) profiles إيميلها مختلف عن إيميل حساب Auth (بيسبب لخبطة عند الدخول/الدعوات)
select p.id as user_id, p.email as profile_email, u.email as auth_email
from public.profiles p
join auth.users u on u.id = p.id
where lower(p.email) <> lower(u.email);

-- (3) منشآت ناقصها مفاتيح feature_flags (التطبيق بيستخدم القيم الافتراضية لحد ما تتضاف).
--     لو ظهر manufacturing ناقص لمنشآت قديمة: شغّل migration 20261213000000 (أو C2 لكل منشأة).
select o.id as org_id, o.name,
       array_agg(k.feature_key order by k.feature_key) as missing_keys
from public.organizations o
cross join (values ('core'), ('manufacturing'), ('hr'), ('cash_vouchers'), ('csv_import'),
                   ('reports_advanced'), ('eta_einvoice')) as k(feature_key)
where not exists (select 1 from public.feature_flags f
                  where f.org_id = o.id and f.feature_key = k.feature_key)
group by o.id, o.name;

-- (4) فحص عزل البيانات بين المنشآت وغيره: استخدم supabase/scripts/statements_isolation_audit.sql
--     وفحص الخزنة: supabase/scripts/cash_reconciliation_audit.sql
