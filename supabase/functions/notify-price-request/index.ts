// notify-price-request
//
// A manager's phone calls this right after staff_save_services, so the owner's
// phone gets a push even with StoreFlow closed. The caller only proves who it
// is (its worker pass); which shop, who sent it and every word of the alert
// come from the shop's own saved requests, never from the caller.
//
// Required secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (shared with send-flow-reminders)

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const money = (n: number) => `₦${Math.round(n).toLocaleString("en-NG")}`;
/** Only requests saved this recently: a replayed call can't keep re-alerting. */
const FRESH_MS = 3 * 60 * 1000;

Deno.serve(async (req) => {
  const pub = Deno.env.get("VAPID_PUBLIC_KEY"), priv = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!pub || !priv) return json(500, { error: "VAPID keys not configured" });
  webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") || "mailto:support@storeflow.app", pub, priv);

  let token = "", deviceKey = "";
  try { ({ token = "", device_key: deviceKey = "" } = await req.json()); } catch { /* empty body */ }
  if (!token || !deviceKey) return json(400, { error: "Missing worker pass" });

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: check } = await supabase.rpc("staff_session_check", { p_token: token, p_device_key: deviceKey }).maybeSingle();
  const session = check as { o_store?: { id: string; data?: any }; o_worker?: { id: string; name?: string }; o_error?: string } | null;
  if (!session || session.o_error || !session.o_store?.id || !session.o_worker?.id) return json(403, { error: "Not a worker of this shop" });

  const storeId = session.o_store.id, staffId = String(session.o_worker.id);
  const { data: row } = await supabase.from("stores").select("data").eq("id", storeId).maybeSingle();
  // Off until the owner turns on "Worker price change requests" in Settings > Notifications.
  if (row?.data?.managerSettings?.phoneAlerts?.priceRequest !== true) return json(200, { sent: 0, reason: "off" });
  const now = Date.now();
  const waiting = ((row?.data?.serviceChangeRequests || []) as any[]).filter((r) =>
    r?.status === "pending" && String(r?._fromStaff?.staffId) === staffId && now - Date.parse(r?._fromStaff?.at) < FRESH_MS);
  if (!waiting.length) return json(200, { sent: 0, reason: "nothing new" });

  // One save sends a request per service; say each item once.
  const lines = new Set<string>();
  for (const r of waiting) {
    for (const item of r.proposed?.addItems || []) lines.add(`New: ${item}`);
    for (const [item, price] of Object.entries(r.proposed?.garmentPrices || {})) lines.add(`${item} ${money(Number(price))}`);
    if (r.proposed?.sellingPrice !== undefined) lines.add(`${r.serviceName} ${money(Number(r.proposed.sellingPrice))}`);
    if (r.isNew) lines.add(`New service: ${r.serviceName}`);
  }
  const who = waiting[0]._fromStaff?.name || session.o_worker.name || "A worker";
  const payload = JSON.stringify({
    title: `🏷️ ${who} wants to change prices`,
    body: `${[...lines].slice(0, 4).join(" · ") || "Price list changes"}. Tap to approve or reject.`,
    tag: `price-request-${staffId}`,
    url: `/?tab=inventory`,
    category: "price_request",
    priority: "critical",
    store_id: storeId,
  });

  const { data: subs } = await supabase.from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("store_id", storeId);
  let sent = 0;
  const dead: string[] = [];
  await Promise.all((subs || []).map(async (s: any) => {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload); sent++; }
    catch (e: any) { if ([404, 410].includes(e?.statusCode)) dead.push(s.id); }
  }));
  if (dead.length) await supabase.from("push_subscriptions").delete().in("id", dead);
  return json(200, { sent });
});
