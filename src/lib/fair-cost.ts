/**
 * Did costs grow fairly? Each cost against the clothes it was used on.
 *
 * "Light went up ₦1,000 on last month" told the owner something was wrong when
 * nothing was: the shop washed more clothes, so it used more light. A cost is
 * only worse when each piece cost more. So every cost here is set against the
 * pieces done in the same days, and what it would have cost at last month's
 * rate is the yardstick: under it is money saved, over it is money lost.
 *
 * Soap and light are counted as they are used up, not on the day they are
 * bought. A ₦17,000 lot of soap bought on the 30th washes clothes for weeks;
 * counted all on the 30th, last month looks expensive and this month free.
 * Each piece carries the cost of the lot it was washed with: what that lot
 * cost over the pieces it washed.
 */

import type { StoreData } from '@/types/store';
import { consumablePace, utilityPace, washesClothes, MIN_PIECES_TO_ESTIMATE, type SupplyPace } from '@/lib/cost-estimator';
import { shopLaundryRecords } from '@/lib/shop-laundry';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const naira = (value: number) => `₦${Math.round(Math.abs(value)).toLocaleString()}`;
const cap = (text: string) => (text ? `${text[0].toUpperCase()}${text.slice(1)}` : text);

/** Fewer days of this month than this and the last two whole months are compared instead. */
export const FAIR_MIN_DAYS = 7;

export interface FairCostRow {
  key: string;
  label: string;
  before: { cost: number; pieces: number; perPiece: number };
  now: { cost: number; pieces: number; perPiece: number };
  /** Positive: saved against last month's rate. Negative: lost. */
  saved: number;
}

export interface FairCostCheck {
  /** "This month so far" and "Last month to the same day", or two whole months. */
  nowLabel: string;
  beforeLabel: string;
  clothesNow: number;
  clothesBefore: number;
  /** Percent, or null when there was nothing before. */
  clothesPct: number | null;
  costNow: number;
  costBefore: number;
  costPct: number | null;
  saved: number;
  rows: FairCostRow[];
}

function monthStart(year: number, month: number): number {
  return new Date(year, month, 1).getTime();
}

/** The same point in the month before: the 16th at noon against its 16th at noon. */
function sameTimeMonthBefore(at: number): number {
  const date = new Date(at);
  const last = new Date(date.getFullYear(), date.getMonth(), 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() - 1, Math.min(date.getDate(), last), date.getHours(), date.getMinutes()).getTime();
}

export function fairWindows(now: number = Date.now()) {
  const date = new Date(now);
  const thisMonth = monthStart(date.getFullYear(), date.getMonth());
  if (date.getDate() >= FAIR_MIN_DAYS) {
    return {
      now: { from: thisMonth, to: now },
      before: { from: monthStart(date.getFullYear(), date.getMonth() - 1), to: sameTimeMonthBefore(now) },
      nowLabel: 'This month so far',
      beforeLabel: 'Last month to the same day',
    };
  }
  const last = new Date(date.getFullYear(), date.getMonth() - 1, 1);
  const before = new Date(date.getFullYear(), date.getMonth() - 2, 1);
  return {
    now: { from: last.getTime(), to: thisMonth },
    before: { from: before.getTime(), to: last.getTime() },
    nowLabel: MONTHS[last.getMonth()],
    beforeLabel: MONTHS[before.getMonth()],
  };
}

type Piece = { at: number; pieces: number; washed: boolean };

/** What a cost came to over some days, a piece carrying its own lot's rate. */
function usedBetween(pace: SupplyPace, records: Piece[], from: number, to: number): { cost: number; pieces: number } {
  const lots = pace.lots;
  const lastRate = [...lots].reverse().find(lot => lot.finished && lot.washed >= MIN_PIECES_TO_ESTIMATE);
  let cost = 0;
  let pieces = 0;
  for (const record of records) {
    if (record.at < from || record.at >= to) continue;
    let lot = null;
    for (const candidate of lots) if (candidate.boughtAt <= record.at) lot = candidate;
    if (!lot) continue;
    const rate = lot.finished && lot.washed >= MIN_PIECES_TO_ESTIMATE
      ? lot.amount / lot.washed
      : pace.perPiece ?? (lastRate ? lastRate.amount / lastRate.washed : null);
    if (rate === null) continue;
    cost += rate * record.pieces;
    pieces += record.pieces;
  }
  return { cost, pieces };
}

export function fairCostCheck(store: StoreData, now: number = Date.now()): FairCostCheck | null {
  const accessCode = String(store.accessCode || '');
  let records: Piece[] = [];
  try {
    records = (accessCode ? shopLaundryRecords(accessCode) : [])
      .map(record => ({ at: Date.parse(String(record.createdAt || '')), pieces: Number(record.pieceCount) || 0, washed: washesClothes(record) }))
      .filter(record => Number.isFinite(record.at) && record.pieces > 0);
  } catch { /* no bundles readable */ }
  const windows = fairWindows(now);
  const clothes = (from: number, to: number) => records.filter(record => record.at >= from && record.at < to).reduce((sum, record) => sum + record.pieces, 0);
  const clothesNow = clothes(windows.now.from, windows.now.to + 1);
  const clothesBefore = clothes(windows.before.from, windows.before.to + 1);
  if (clothesNow < MIN_PIECES_TO_ESTIMATE || clothesBefore < MIN_PIECES_TO_ESTIMATE) return null;

  const rows: FairCostRow[] = [];
  const add = (pace: SupplyPace, label: string, key: string, counts: Piece[]) => {
    const before = usedBetween(pace, counts, windows.before.from, windows.before.to + 1);
    const current = usedBetween(pace, counts, windows.now.from, windows.now.to + 1);
    if (before.pieces < MIN_PIECES_TO_ESTIMATE || current.pieces < MIN_PIECES_TO_ESTIMATE || before.cost <= 0 || current.cost <= 0) return;
    const beforeRate = before.cost / before.pieces;
    const nowRate = current.cost / current.pieces;
    rows.push({
      key,
      label,
      before: { cost: Math.round(before.cost), pieces: before.pieces, perPiece: beforeRate },
      now: { cost: Math.round(current.cost), pieces: current.pieces, perPiece: nowRate },
      saved: Math.round(beforeRate * current.pieces - current.cost),
    });
  };
  const washed = records.filter(record => record.washed);
  for (const pace of consumablePace(store)) add(pace, cap(pace.key.replace(/\s+[x×]\s*\d+$/i, '')), `soap:${pace.key}`, washed);
  for (const pace of utilityPace(store)) add(pace, pace.key === 'electricity' ? 'Light' : cap(pace.key), `bill:${pace.key}`, records);
  if (!rows.length) return null;

  rows.sort((a, b) => Math.abs(b.saved) - Math.abs(a.saved));
  const costNow = rows.reduce((sum, row) => sum + row.now.cost, 0);
  const costBefore = rows.reduce((sum, row) => sum + row.before.cost, 0);
  const pct = (now: number, before: number) => (before > 0 ? ((now - before) / before) * 100 : null);
  return {
    nowLabel: windows.nowLabel,
    beforeLabel: windows.beforeLabel,
    clothesNow,
    clothesBefore,
    clothesPct: pct(clothesNow, clothesBefore),
    costNow,
    costBefore,
    costPct: pct(costNow, costBefore),
    saved: rows.reduce((sum, row) => sum + row.saved, 0),
    rows,
  };
}

const moved = (pct: number | null) => {
  if (pct === null) return '';
  const rounded = Math.round(Math.abs(pct));
  if (rounded === 0) return 'about the same';
  return `${rounded}% ${pct > 0 ? 'more' : 'less'}`;
};

/** "You washed 25% more clothes. Costs grew only 17%. Because of that, you saved ₦3,500." */
export function fairCostSentence(check: FairCostCheck): string {
  const clothes = check.clothesPct === null ? '' : Math.round(check.clothesPct) === 0
    ? 'You washed about as many clothes as before.'
    : `You washed ${moved(check.clothesPct)} clothes.`;
  const costs = check.costPct === null ? '' : Math.round(check.costPct) === 0
    ? 'Costs stayed about the same.'
    : `Costs ${check.costPct > 0 ? 'grew' : 'fell'} ${Math.round(Math.abs(check.costPct))}%.`;
  const result = Math.abs(check.saved) < 100
    ? 'Each piece cost about the same as before.'
    : check.saved > 0
      ? `For the work done, you saved ${naira(check.saved)}.`
      : `For the work done, you lost ${naira(check.saved)}: each piece cost more than before.`;
  return [clothes, costs, result].filter(Boolean).join(' ');
}

/** For a cost that lost money: what to look at. */
export function fairCostHint(check: FairCostCheck): string {
  const worst = check.rows.filter(row => row.saved <= -100).sort((a, b) => a.saved - b.saved)[0];
  if (!worst) return 'A cost that went up is only bad if it went up more than the work.';
  return `A cost that went up is only bad if it went up more than the work. ${worst.label} cost more for each piece, so check it first.`;
}
