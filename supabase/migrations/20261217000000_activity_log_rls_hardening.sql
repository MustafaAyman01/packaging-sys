-- تقوية سجل الأنشطة: منع تزوير user_id عند الإدراج (idempotent).
-- 1) سياسة الإدراج: نفس المنظمة + user_id إما NULL أو = auth.uid().
-- 2) Trigger: يفرض user_id = auth.uid() عندما توجد جلسة مستخدم (يغطي RPCs وطلبات العميل)،
--    ويترك القيمة كما هي عند عدم وجود auth.uid() (مهام الخدمة/السيرفر).
-- 3) فهرس إضافي لتسريع التصفية. لا تغيير على UPDATE/DELETE (السجل غير قابل للتعديل).
drop policy if exists activity_log_insert on public.activity_log;
create policy activity_log_insert on public.activity_log for insert
  with check (
    org_id = get_my_org_id()
    and (user_id is null or user_id = auth.uid())
  );

create or replace function public.activity_log_enforce_user()
returns trigger
language plpgsql
security invoker
set search_path to 'public'
as $$
begin
  if auth.uid() is not null then
    new.user_id := auth.uid();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_activity_log_enforce_user on public.activity_log;
create trigger trg_activity_log_enforce_user
  before insert on public.activity_log
  for each row execute function public.activity_log_enforce_user();

create index if not exists idx_activity_log_org_table_date
  on public.activity_log (org_id, table_name, created_at desc);
