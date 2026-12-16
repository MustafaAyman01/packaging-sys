-- إصلاح: "new row for relation payments violates check constraint payments_method_check"
-- عند الدفع بإنستاباي أو فودافون كاش من نقطة البيع.
--
-- السبب: قيد method على قاعدة الإنتاج (أُضيف يدويًا خارج الـ migrations) كان أضيق من القيم
-- التي تقبلها الواجهة (PAYMENT_METHODS) ودوال record_payment / create_invoice_with_effects.
--
-- الحل: استبدال أي قيد CHECK على عمود method في جداول طرق الدفع بقيد موحّد يشمل كل القيم المعتمدة.
--  * آمن لإعادة التشغيل (idempotent).
--  * NOT VALID: لا يفحص الصفوف الحالية (لا فقد بيانات ولا فشل بسبب قيم قديمة)، ويُطبَّق على أي إدراج/تعديل جديد.
--  * 'card' مُدرجة للتوافق الخلفي مع بيانات قديمة محتملة (لا تعرضها الواجهة).
--  * دوال ملخص الخزنة (get_cash_session_summary) لا تحتاج تعديل: الرصيد المتوقع للدرج يحسب method = 'cash' فقط،
--    والطرق غير النقدية تظهر في non_cash للمطابقة فقط ولا تؤثر على الدرج.

do $$
declare
  v_table text;
  v_con record;
  v_allowed constant text := $c$ ('cash','vodafone_cash','instapay','bank_transfer','check','card','other') $c$;
begin
  foreach v_table in array array['payments','cash_vouchers','expenses','advances','salary_payments'] loop
    -- تخطّي الجدول لو مش موجود أو ما فيهوش عمود method
    if not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = v_table and column_name = 'method'
    ) then
      continue;
    end if;

    -- حذف أي قيد CHECK قديم على عمود method (باسم مختلف أو قيم أضيق)
    for v_con in
      select c.conname
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
       where c.conrelid = format('public.%I', v_table)::regclass
         and c.contype = 'c'
         and a.attname = 'method'
         and c.conname <> v_table || '_method_check'
    loop
      execute format('alter table public.%I drop constraint %I', v_table, v_con.conname);
    end loop;

    -- إعادة إنشاء القيد الموحّد
    execute format('alter table public.%I drop constraint if exists %I', v_table, v_table || '_method_check');
    execute format(
      'alter table public.%I add constraint %I check (method in %s) not valid',
      v_table, v_table || '_method_check', v_allowed
    );
  end loop;
end $$;
