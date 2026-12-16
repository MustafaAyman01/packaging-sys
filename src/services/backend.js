import { sb } from "./supabaseClient";

let ready = false;
export async function isHardenedBackend() {
  if (!sb) return false;
  if (ready) return true;
  const { data, error } = await sb.rpc("returns_mfg_ready");
  if (error) {
    if (error.code === "PGRST202") return false;
    throw error;
  }
  ready = data === true;
  return ready;
}

let flowsReady = false;
export async function isInvoiceFlowsReady() {
  if (!sb) return false;
  if (flowsReady) return true;
  const { data, error } = await sb.rpc("invoice_flows_ready");
  if (error) {
    if (error.code === "PGRST202") return false;
    throw error;
  }
  flowsReady = data === true;
  return flowsReady;
}
