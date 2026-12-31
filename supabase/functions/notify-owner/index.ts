// notify-owner
//
// Owner phone alerts, each behind its own switch in Settings > Notifications
// (managerSettings.phoneAlerts, all off until turned on). Only the database
// calls this - store and order triggers, and the evening cron - with the same
// Vault secret send-order-push uses, so a browser can't make it send anything.
// Whether to send is read fresh from the shop here, never taken from the call.
// New order alerts are not here: send-order-push still sends those, always.
//
// Deploy with verify_jwt false (the trigger presents the secret, not a JWT).
// Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (shared with send-order-push)

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
import { type Alert, dailySummary, jobAlert, storeChangeAlerts } from "./alerts.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  const pub = Deno.env.get("VAPID_PUBLIC_KEY"), priv = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!pub || !priv) return json(500, { error: "VAPID keys not configured" });
  webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") || "mailto:support@storeflow.app", pub, priv);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const secret = req.headers.get("x-storeflow-internal-secret") || "";
  const { data: ok } = secret
    ? await supabase.rpc("verify_order_push_internal_secret", { p_secret: secret })
    : { data: false };
  if (ok !== true) return json(401, { error: "Unauthorized" });

  let body: any = {};
  try { body = await req.json(); } catch { /* empty */ }

  async function send(storeId: string, alerts: Alert[]) {
    if (!alerts.length) return 0;
    const { data: subs } = await supabase.from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("store_id", storeId);
    let sent = 0;
    const dead = new Set<string>();
    for (const a of alerts) {
      const payload = JSON.stringify({
        title: a.title, body: a.body, tag: a.tag, url: a.url, store_id: storeId,
        type: "owner_alert", category: "owner_alert", priority: a.critical ? "critical" : "normal",
      });
      await Promise.all((subs || []).map(async (s: any) => {
        try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload); sent++; }
        catch (e: any) { if ([404, 410].includes(e?.statusCode)) dead.add(s.id); }
      }));
    }
    if (dead.size) await supabase.from("push_subscriptions").delete().in("id", [...dead]);
    return sent;
  }

  const switchesOf = (data: any) => (data?.managerSettings?.phoneAlerts || {}) as Record<string, boolean>;

  if (body.event === "daily_summary") {
    const { data: rows } = await supabase.from("stores").select("id, business_name, timezone, data")
      .eq("data->managerSettings->phoneAlerts->>dailySummary", "true");
    let sent = 0;
    for (const row of rows || []) {
      sent += await send(row.id, [dailySummary(row.data, row.business_name, row.timezone || "Africa/Lagos")]);
    }
    return json(200, { stores: (rows || []).length, sent });
  }

  const storeId = String(body.store_id || "");
  if (!storeId) return json(400, { error: "store_id is required" });
  const { data: store } = await supabase.from("stores").select("id, timezone, data").eq("id", storeId).maybeSingle();
  if (!store) return json(404, { error: "Store not found" });
  const on = switchesOf(store.data);

  if (body.event === "store_change") {
    const alerts = storeChangeAlerts(body.before || {}, body.after || {}, on, store.timezone || "Africa/Lagos");
    return json(200, { sent: await send(storeId, alerts), alerts: alerts.length });
  }

  if (body.event === "job") {
    if (!on.jobs) return json(200, { sent: 0, reason: "off" });
    const { data: order } = await supabase.from("orders")
      .select("id, store_id, customer_name, order_number, client_ref, workflow_stage")
      .eq("id", String(body.order_id || "")).eq("store_id", storeId).maybeSingle();
    if (!order) return json(404, { error: "Order not found" });
    const debts = Array.isArray(store.data?.pendingPayments) ? store.data.pendingPayments : [];
    const owes = Number(debts.find((p: any) => p?.id === `laundry-${order.client_ref}`)?.balance) || 0;
    const alert = jobAlert(String(order.workflow_stage), order, owes);
    return json(200, { sent: await send(storeId, alert ? [alert] : []) });
  }

  return json(400, { error: "Unknown event" });
});
