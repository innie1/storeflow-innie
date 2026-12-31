// The words of every owner phone alert, worked out from the shop's own saved
// records. Plain TypeScript with no imports, so the app's tests can run it.

export type Switches = Record<string, boolean | undefined>;
export interface Alert { key: string; title: string; body: string; tag: string; url: string; critical?: boolean }

/** What the database trigger hands over: the newest few of each record list (see the migration). */
export interface View {
  sales?: any[]; expenses?: any[]; staffExpenseRequests?: any[]; shifts?: any[];
  stockCountAudits?: any[]; undone?: any[]; products?: any[]; supplies?: any[]; minStock?: number;
}

const DAY = 86400000;
export const money = (n: number) => `₦${Math.round(Math.abs(Number(n) || 0)).toLocaleString('en-NG')}`;
const recent = (iso: unknown, now: number) => { const t = Date.parse(String(iso)); return t > now - DAY && t <= now + 60000; };
const short = (lines: string[], max = 3) => lines.slice(0, max).join(' · ') + (lines.length > max ? ` · +${lines.length - max} more` : '');
const words = (s: unknown) => String(s ?? '').replace(/_/g, ' ').trim();

/** Records in `after` that `before` did not have. Old records shuffled into view are never news. */
function added(before: any[] | undefined, after: any[] | undefined, at: (x: any) => unknown, now: number, key = (x: any) => String(x?.id)) {
  const had = new Set((before || []).map(key));
  return (after || []).filter(x => x && !had.has(key(x)) && recent(at(x), now));
}

export function clock(iso: string, tz: string) {
  try { return new Intl.DateTimeFormat('en-NG', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso)); }
  catch { return ''; }
}

export function dayIn(iso: unknown, tz: string) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(String(iso))); }
  catch { return String(iso).slice(0, 10); }
}

export function storeChangeAlerts(before: View, after: View, on: Switches, tz = 'Africa/Lagos', now = Date.now()): Alert[] {
  const out: Alert[] = [];

  if (on.paymentIn) {
    const paid = added(before.sales, after.sales, s => s.date, now).filter(s => Number(s.total) > 0 && !s.returnOf);
    if (paid.length) out.push({
      key: 'paymentIn',
      title: `💰 ${money(paid.reduce((t, s) => t + Number(s.total), 0))} received`,
      body: short(paid.map(s => [money(s.total), s.customerName || s.productName, s.paymentMethod && `(${words(s.paymentMethod)})`, s.recordedByName && `by ${s.recordedByName}`].filter(Boolean).join(' '))),
      tag: `pay-in-${paid[0].id}`, url: '/?tab=dashboard',
    });
  }

  if (on.paymentUndo) {
    const undoKey = (u: any) => `${u?.saleId || u?.date}|${u?.undoneAt}`;
    for (const u of added(before.undone, after.undone, u => u.undoneAt, now, undoKey)) out.push({
      key: 'paymentUndo', critical: true,
      title: `↩️ ${money(u.amount)} payment undone`,
      body: `${u.undoneBy || 'Someone'} took back ${money(u.amount)}${u.customerName ? ` from ${u.customerName}` : ''}${u.reason ? `. Reason: ${words(u.reason)}` : ''}.`,
      tag: `pay-undo-${undoKey(u)}`, url: '/?tab=dashboard',
    });
  }

  if (on.stockLoss) {
    const short_ = added(before.stockCountAudits, after.stockCountAudits, a => a.date, now).filter(a => Number(a.variance) < 0);
    if (short_.length) out.push({
      key: 'stockLoss', critical: true,
      title: '⚠️ Stock count came up short',
      body: short(short_.map(a => `${a.product}: ${Math.abs(Number(a.variance))} missing`)),
      tag: `stock-short-${short_[0].id}`, url: '/?tab=inventory',
    });
  }

  if (on.stockExpenses) {
    const limit = (p: any) => Number(p?.reorderLevel ?? after.minStock ?? 5);
    const low = (p: any) => p && typeof p.quantity === 'number' && p.quantity <= limit(p);
    const wasLow = new Set((before.products || []).filter(low).map(p => String(p.id)));
    const hadSupplyFlag = new Map((before.supplies || []).map(s => [String(s?.id), s?.lowSince]));
    const lines = [
      ...(after.products || []).filter(p => low(p) && !wasLow.has(String(p.id))).map(p => `${p.name}: ${p.quantity} left`),
      ...(after.supplies || []).filter(s => s?.lowSince && hadSupplyFlag.get(String(s.id)) !== s.lowSince)
        .map(s => `${s.name} is running out${s.lowReportedBy ? ` (${s.lowReportedBy})` : ''}`),
    ];
    if (lines.length) out.push({ key: 'stockExpenses', title: '📦 Stock running low', body: short(lines), tag: `stock-low-${dayIn(new Date(now).toISOString(), tz)}`, url: '/?tab=inventory' });

    const spent = [
      ...added(before.expenses, after.expenses, e => e.date, now).map(e => `${money(e.amount)} ${words(e.category)}${e.note ? ` (${e.note})` : ''}`),
      ...added(before.staffExpenseRequests, after.staffExpenseRequests, e => e.recordedAt || e.date, now)
        .map(e => `${e.recordedBy?.name || 'A worker'} spent ${money(e.amount)} on ${words(e.category)}${e.status === 'pending' ? ', waiting for your OK' : ''}`),
    ];
    if (spent.length) out.push({ key: 'stockExpenses', title: '🧾 Money spent', body: short(spent), tag: `expense-${now}`, url: '/?tab=dashboard' });
  }

  if (on.staff) {
    const old = new Map((before.shifts || []).map(s => [String(s?.id), s]));
    for (const s of added(before.shifts, after.shifts, s => s.startTime, now)) out.push({
      key: 'staff', title: `🕘 ${s.staffName || 'A worker'} clocked in`, body: `Started at ${clock(s.startTime, tz)}.`, tag: `shift-in-${s.id}`, url: '/?tab=dashboard',
    });
    for (const s of after.shifts || []) {
      if (!s?.endTime || old.get(String(s.id))?.endTime || !old.has(String(s.id)) || !recent(s.endTime, now)) continue;
      out.push({
        key: 'staff', title: `🔒 ${s.staffName || 'A worker'} closed their shift`,
        body: `At ${clock(s.endTime, tz)}, ${Number(s.salesMade) || 0} sales, ${money(s.revenue)} taken${typeof s.closingCash === 'number' ? `, ${money(s.closingCash)} cash counted` : ''}.`,
        tag: `shift-out-${s.id}`, url: '/?tab=dashboard',
      });
    }
  }
  return out;
}

/** Clothes ready or handed out. `owes` is what is still unpaid on the bundle. */
export function jobAlert(stage: string, order: { id: string; customer_name?: string; order_number?: string }, owes: number): Alert | null {
  const who = order.customer_name || 'A customer';
  const ref = order.order_number ? ` (${order.order_number})` : '';
  const debt = owes > 0 ? ` They still owe ${money(owes)}.` : '';
  if (stage === 'ready') return { key: 'jobs', title: `👕 Clothes ready: ${who}`, body: `The bundle${ref} is ready for pick-up.${debt}`, tag: `job-${order.id}`, url: '/?tab=orders' };
  if (stage === 'collected') return {
    key: 'jobs', title: owes > 0 ? `🤝 Handed out, still owes ${money(owes)}` : `🤝 Clothes handed out: ${who}`,
    body: owes > 0 ? `${who} took the bundle${ref} with ${money(owes)} unpaid.` : `${who} collected the bundle${ref}, fully paid.`,
    tag: `job-${order.id}`, url: '/?tab=orders',
  };
  return null;
}

/** The evening alert: today's money in and out, and what customers still owe. */
export function dailySummary(data: any, shop: string, tz: string, now = Date.now()): Alert {
  const today = dayIn(new Date(now).toISOString(), tz);
  const sales = (Array.isArray(data?.sales) ? data.sales : []).filter((s: any) => dayIn(s?.date, tz) === today);
  const taken = sales.reduce((t: number, s: any) => t + (Number(s.total) || 0), 0);
  const count = sales.filter((s: any) => Number(s.total) > 0).length;
  const spent = (Array.isArray(data?.expenses) ? data.expenses : []).filter((e: any) => dayIn(e?.date, tz) === today)
    .reduce((t: number, e: any) => t + (Number(e.amount) || 0), 0);
  const owing = (Array.isArray(data?.pendingPayments) ? data.pendingPayments : []).filter((p: any) => Number(p?.balance) > 0);
  const owed = owing.reduce((t: number, p: any) => t + Number(p.balance), 0);
  return {
    key: 'dailySummary',
    title: `📊 ${shop || 'Your shop'} today: ${money(taken)}`,
    body: [`${count} payment${count === 1 ? '' : 's'}`, `${money(spent)} spent`, owing.length ? `${owing.length} customer${owing.length === 1 ? ' owes' : 's owe'} ${money(owed)}` : 'nobody owes'].join(' · '),
    tag: `daily-${today}`, url: '/?tab=dashboard',
  };
}
