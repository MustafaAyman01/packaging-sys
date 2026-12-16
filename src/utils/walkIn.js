export const WALK_IN_CLIENT_NAME = "عميل نقدي (بيع سريع)";

export const isWalkInClient = (c) => !!c && (c.name || "").trim().startsWith("عميل نقدي");

export const getWalkInClientIds = (data) =>
  new Set((data.clients || []).filter(isWalkInClient).map((c) => c.id));

export const isWalkInInvoice = (inv, walkInIds) =>
  !!inv && inv.type === "sale" && walkInIds.has(inv.client_id);
