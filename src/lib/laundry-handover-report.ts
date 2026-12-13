import type { PeriodBundle } from './period-report';
import { mergeLaundryPickups, readLaundryPickups, pickupPieces } from './laundry-pickup';

export function collectionTime(bundle: Pick<PeriodBundle, 'workflowStage' | 'stageHistory' | 'stageUpdatedAt' | 'stageTimeFromOrderEdit'>): number {
  if (bundle.workflowStage !== 'collected') return NaN;
  const history = (bundle.stageHistory || []).filter(step => step.stage === 'collected').map(step => Date.parse(step.at)).filter(Number.isFinite);
  return history.length ? Math.max(...history) : bundle.stageTimeFromOrderEdit ? NaN : Date.parse(bundle.stageUpdatedAt || '');
}

export interface HandoverVisit {
  at: number;
  order: string;
  items: string;
  count: number | null;
  remaining: number | null;
}

export function handoverVisits(bundles: PeriodBundle[], from: number, to: number): HandoverVisit[] {
  const visits: HandoverVisit[] = [];
  for (const bundle of bundles) {
    const total = Number(bundle.pieceCount);
    const known = Number.isSafeInteger(total) && total > 0;
    const order = bundle.tagCode || bundle.clientRef;
    let visited = 0;
    const pickups = mergeLaundryPickups(readLaundryPickups(bundle.pickups));
    for (const pickup of pickups) {
      const at = Date.parse(pickup.at);
      const quantity = pickup.lines.reduce((n, line) => n + line.quantity, 0);
      const count = known ? Math.min(quantity, total - visited) : quantity;
      visited += count;
      if (count && at >= from && at < to) visits.push({ at, order, count, remaining: known ? total - visited : null,
        items: pickup.lines.map(line => line.quantity + ' × ' + line.garment).join(', ') });
    }
    const at = collectionTime(bundle);
    if (at >= from && at < to && (!known || visited < total)) {
      const garments = (bundle.garments || []).map(g => ({ garment: g.garmentType, quantity: g.quantity }));
      const items = pickupPieces(garments, pickups).filter(g => g.remaining > 0).map(g => g.remaining + ' × ' + g.garment).join(', ');
      visits.push({ at, order, items, count: known ? total - visited : null, remaining: 0 });
    }
  }
  return visits.sort((a,b) => b.at - a.at);
}

export function piecesHandedBack(bundles: PeriodBundle[], from: number, to: number) {
  const rows = handoverVisits(bundles, from, to);
  return { pieces: rows.reduce((n,r) => n + (r.count ?? 0), 0), unknown: rows.filter(r => r.count === null).length };
}
