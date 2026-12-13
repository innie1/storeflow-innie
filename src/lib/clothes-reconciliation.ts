import type { PeriodBundle } from './period-report';
import { collectionTime } from './laundry-handover-report';
import { mergeLaundryPickups, readLaundryPickups } from './laundry-pickup';

/** Count movements in [from, to). Delivery leaves the building at dispatch. */
export function reconcileClothes(bundles: PeriodBundle[], from: number, to: number) {
  let opening = 0, received = 0, handed = 0, dispatched = 0;
  const orders: { ref: string; name: string; pieces: number }[] = [];
  const uncertain: string[] = [];
  for (const b of bundles) {
    const name = (b.tagCode || b.clientRef) + ' · ' + (b.customerName || 'Customer');
    const created = Date.parse(b.createdAt);
    if (created >= to) continue;
    const runs = b.runEvents || [];
    const picked = runs.find(e => e.status === 'picked_up');
    if (b.runStatus === 'awaiting_pickup' && !picked) continue;
    const arrival = b.fulfillment === 'pickup' ? Date.parse(picked?.at || '') : created;
    if (arrival >= to) continue;
    const total = Number(b.pieceCount) || (b.garments || []).reduce((sum,g) => sum + Number(g.quantity), 0);
    const sent = runs.find(e => e.status === 'out_for_delivery') || runs.find(e => e.status === 'delivered');
    const delivery = !!sent || b.runStatus === 'out_for_delivery' || b.runStatus === 'delivered';
    const exit = delivery ? Date.parse(sent?.at || '') : collectionTime(
      b.stageTimeFromOrderEdit ? { ...b, stageUpdatedAt: undefined } : b);
    if (exit < from && !(exit < arrival)) continue;
    const visits = readLaundryPickups(b.pickups);
    let before = 0, during = 0;
    let invalid = !(arrival > 0) || !Number.isSafeInteger(total) || total <= 0
      || visits.length !== (b.pickups?.length ?? 0);
    for (const visit of mergeLaundryPickups(visits)) {
      const at = Date.parse(visit.at);
      if (at >= to) continue;
      if (at < arrival || at > exit) invalid = true;
      const count = visit.lines.reduce((n,line) => n + line.quantity, 0);
      if (at < from) before += count;
      else during += count;
    }
    const rest = total - before - during;
    if (rest > 0 && (delivery || b.workflowStage === 'collected') && !Number.isFinite(exit)) invalid = true;
    if (invalid || rest < 0 || exit < arrival) {
      uncertain.push(name);
      continue;
    }
    if (arrival < from) opening += total - before;
    else received += total;
    handed += during;
    if (exit < to) {
      if (delivery) dispatched += rest;
      else handed += rest;
    } else if (rest > 0) orders.push({ ref: b.clientRef, name, pieces: rest });
  }
  return { opening, received, handed, dispatched, expected: opening + received - handed - dispatched, orders, uncertain };
}
