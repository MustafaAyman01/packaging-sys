import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
export { SUPABASE_URL, SUPABASE_ANON_KEY };

export const SUPABASE_ENABLED = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

export const sb = SUPABASE_ENABLED ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

export const DEFAULT_FEATURES = {
  core: true,
  manufacturing: true,
  hr: true,
  cash_vouchers: true,
  csv_import: true,
  reports_advanced: true,
  eta_einvoice: false,
};
