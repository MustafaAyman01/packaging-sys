-- موثّق: اتطبّق على Production وتأكّد بكويري التحقق (anon=false و authenticated=true على الـ 8 دوال).
-- ============================================================
-- سحب صلاحية التنفيذ من anon على دوال الـ RPC.
-- Supabase بيمنح EXECUTE لـ anon تلقائيًا على أي دالة جديدة في public، و revoke ... from public
-- ما بيشيلهاش. الدوال دي أصلاً بترفض الطلب (Not authorized) لأن مفيش مستخدم مسجّل،
-- بس مفيش داعي تفضل ظاهرة للزوّار. authenticated و service_role مبيتأثروش.
-- ============================================================
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('record_payment', 'create_invoice_with_effects', 'record_invoice_return',
                        'open_cash_session', 'close_cash_session', 'get_cash_session_summary',
                        'apply_stock_delta', 'apply_stocktake')
  loop
    execute format('revoke execute on function %s from anon', r.sig);
  end loop;
end $$;
