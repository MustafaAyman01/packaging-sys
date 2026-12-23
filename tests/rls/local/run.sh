#!/usr/bin/env bash
# يطبّق كل الـ migrations على Postgres محلي مؤقت ثم يختبر الصلاحيات.
# يحتاج صلاحية إنشاء قاعدة بيانات (اضبط PGHOST/PGUSER حسب بيئتك).
set -euo pipefail
cd "$(dirname "$0")"
DB=rls_local_test
dropdb --if-exists $DB && createdb $DB
q() { psql -q -v ON_ERROR_STOP=1 -d $DB "$@"; }
q -f supabase_stub.sql
for f in ../../../supabase/migrations/*.sql; do
  # محاكاة قيد الإنتاج القديم قبل الـ migration الجديد
  if [[ $f == *20261214000000* ]]; then
    q -c "alter table public.invoices add constraint invoices_status_check check (status in ('draft','partial','paid','cancelled'))"
  fi
  # محاكاة قيد الإنتاج الضيق على payments قبل migration طرق الدفع
  if [[ $f == *20261218000000* ]]; then
    q -c "alter table public.payments add constraint payments_method_check check (method in ('cash','bank_transfer','check','other'))"
  fi
  q -f "$f" >/dev/null
done
q -f ../../../supabase/migrations/20261214000000_schema_drift_and_rls_tightening.sql  # إعادة التشغيل
q -f ../../../supabase/migrations/20261215000000_returns_and_manufacturing.sql
q -f ../../../supabase/migrations/20261216000000_atomic_invoice_payment_flows.sql  # إعادة التشغيل
q -f ../../../supabase/migrations/20261218000000_payment_methods_constraint_fix.sql  # إعادة التشغيل
q -f permissions_test.sql >/dev/null
q -f returns_mfg_test.sql >/dev/null
q -f invoice_payment_flows_test.sql 2>&1 | grep -c PASS | sed "s/^/invoice_payment_flows PASS count: /"
q -f payment_methods_test.sql 2>&1 | grep -c PASS | sed "s/^/payment_methods PASS count: /"
q -f edit_collect_cancel_return_test.sql 2>&1 | grep -c PASS | sed "s/^/edit_collect_cancel_return PASS count: /"
echo "ALL PASSED"
