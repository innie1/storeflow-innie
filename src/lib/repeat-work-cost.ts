import type { StoreData } from '@/types/store';
import type { LaundryIssue } from './laundry-issues';
import { consumablePace, estimateUnitCost, utilityKey } from './cost-estimator';
import { consumableAsk } from './trade-supplies';

/** Estimated resource use only. This never creates an expense or a wage claim. */
export function repeatWorkCost(store: StoreData, issues: LaundryIssue[], from: number, to: number) {
  const orders = new Map<string, { code: string; washed: number; ironed: number }>();
  let washed = 0, ironed = 0;
  for (const issue of issues) {
    const at = Date.parse(issue.resolvedAt || '');
    if (!(at >= from && at < to) || !(issue.rewashed || issue.reironed)) continue;
    const row = orders.get(issue.clientRef) || { code: issue.orderCode, washed: 0, ironed: 0 };
    row.washed += issue.rewashed || 0;
    row.ironed += issue.reironed || 0;
    washed += issue.rewashed || 0;
    ironed += issue.reironed || 0;
    orders.set(issue.clientRef, row);
  }
  const steps = washed + ironed;
  const scoped = { ...store, expenses: (store.expenses || []).filter(e => Date.parse(e.date) < to &&
    (e.category !== 'Utilities' || ['electricity','fuel'].includes(utilityKey(e)))) };
  const noun = consumableAsk(store).noun.toLowerCase();
  const soapRates = washed ? consumablePace(scoped).filter(p => !p.forAllPieces && p.perPiece !== null &&
    (p.key === noun || /\b(soap|detergent|ariel|omo|klin)\b/.test(p.key))) : [];
  const soap = !washed ? 0 : soapRates.length
    ? Math.round(washed * soapRates.reduce((n,p) => n + (p.perPiece || 0), 0)) : null;
  const costs = steps ? estimateUnitCost(scoped, 30, to, from) : null;
  const energy = costs?.breakdown.find(p => p.category === 'Utilities')?.amount;
  const power = !steps ? 0 : energy && costs?.steps ? Math.round(steps * energy / costs.steps) : null;
  let amount = 0, pieces = 0;
  for (const claim of store.pieceWork || []) {
    const at = Date.parse(claim.readyAt || claim.at);
    if (!claim.approved || claim.task !== 'ironing' || !(at >= from && at < to)
      || !(claim.quantity > 0 && claim.amount > 0)) continue;
    amount += Number(claim.amount);
    pieces += Number(claim.quantity);
  }
  const labour = !ironed ? 0 : pieces ? Math.round(ironed * amount / pieces) : null;
  const complete = soap !== null && power !== null && labour !== null;
  const known = (soap ?? 0) + (power ?? 0) + (labour ?? 0);
  return { orders, soap, power, labour, complete, known };
}
