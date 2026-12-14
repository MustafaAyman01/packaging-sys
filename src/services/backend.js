import { sb } from "./supabaseClient";

// هل migration المرتجعات والتصنيع (20261215000000) متطبقة؟ قبلها نستمر على المسار القديم.
let ready = false;
export async function isHardenedBackend() {
  if (!sb) return false;
  if (ready) return true;
  const { data, error } = await sb.rpc("returns_mfg_ready");
  if (error) {
    if (error.code === "PGRST202") return false; // الدالة غير موجودة
    throw error;
  }
  ready = data === true;
  return ready;
}
