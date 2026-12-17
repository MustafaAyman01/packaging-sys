import { db } from "../db/index.js";
import { createLocalBackend } from "../db/local/backend.js";
import { createAuth } from "../db/local/auth.js";

export const SUPABASE_URL = undefined;
export const SUPABASE_ANON_KEY = undefined;
export const SUPABASE_ENABLED = false;
export const sb = createLocalBackend(db, { auth: createAuth(db, globalThis.sessionStorage) });

export const DEFAULT_FEATURES = {
  core: true,
  manufacturing: true,
  hr: true,
  cash_vouchers: true,
  csv_import: true,
  reports_advanced: true,
  eta_einvoice: false,
};
