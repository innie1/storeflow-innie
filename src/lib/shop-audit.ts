/**
 * A shop audit: everything the shop should have, set beside what is really
 * there, and signed by the people present.
 *
 * Done when a worker or a manager leaves - so the person taking over starts
 * from the true numbers and nobody is blamed later for what was already gone -
 * or as a spot check at any time. The app fills in what should be there from
 * its own records; the people count what is there. A reason is asked only
 * where the two differ.
 *
 * Once signed an audit is kept exactly as it was. The counts can become the
 * shop's new cash and stock figures (a physical count beats anything the app
 * worked out), but the audit itself is never edited.
 */
import type { ShopAudit, ShopAuditPerson, ShopAuditReason, StaffMember, StoreData } from '@/types/store';
import type { LocalLaundryRecord } from '@/lib/laundry-offline';
import { pickupPieces } from '@/lib/laundry-pickup';
import { supplyStock } from '@/lib/supply-stock';
import { leavingPay } from '@/lib/worker-leaving';
import { resolveBusinessType, runsATill } from '@/lib/business-runtime';
import { recordInventoryMovement } from '@/lib/store-data/inventory-movements';
import { setActualBalance } from '@/lib/store-data/money';
import { generateId } from '@/lib/store-data/ids';
import { recordActivityLog } from '@/lib/activity-log';
import { money } from '@/lib/inventory-sale-math';
import { staffPinMatches } from '@/lib/staff-pin';

export const AUDIT_REASONS: { id: ShopAuditReason; label: string }[] = [
  { id: 'worker_leaving', label: 'Worker leaving' },
  { id: 'manager_leaving', label: 'Manager leaving' },
  { id: 'spot_check', label: 'Spot check' },
];

/** Things every shop has that are easy to walk off with. */
const USUAL_THINGS = ['Shop keys', 'Shop phone'];

const naira = (value: number) => `₦${Math.round(value).toLocaleString()}`;
const time = (value: string | undefined) => Date.parse(String(value || '')) || 0;

export const isLeaving = (reason: ShopAuditReason) => reason !== 'spot_check';

/** Signed audits, newest first. */
export function signedAudits(store: StoreData): ShopAudit[] {
  return [...(store.shopAudits || [])].sort((a, b) => time(b.signedAt) - time(a.signedAt));
}

/**
 * How much cash should be in the shop.
 *
 * A shop that runs a till keeps its cash balance as it sells, and the Cash
 * Drawer already treats that as the figure a count is checked against.
 *
 * A laundry does not: its counter payments are not added to that balance.
 * There, the last audit's count is the starting point, with the cash taken in
 * and the cash spent since. With no audit before, there is nothing to compare
 * with - this count becomes the starting point. Null says so.
 */
export function expectedCash(store: StoreData): number | null {
  if (runsATill(store)) return typeof store.cashBalance === 'number' ? money(store.cashBalance) : null;
  const last = signedAudits(store).find(audit => typeof audit.cash.counted === 'number');
  if (!last || last.cash.counted === undefined) return null;
  const since = time(last.signedAt);
  const cashIn = (store.sales || []).filter(sale => time(sale.date) > since).reduce((sum, sale) => {
    const cash = sale.paymentAllocation ? sale.paymentAllocation.cash : sale.paymentMethod === 'cash' ? sale.total : 0;
    return sum + (Number(cash) || 0);
  }, 0);
  const cashOut = (store.expenses || []).filter(expense => time(expense.date) > since && expense.paidFrom === 'cash')
    .reduce((sum, expense) => sum + (Number(expense.amount) || 0), 0);
  return money(last.cash.counted + cashIn - cashOut);
}

/** Pieces of a bundle still in the shop, after any handed over early. */
function piecesHere(record: LocalLaundryRecord): number {
  const lines = (record.garments || []).map(item => ({ garment: String(item.garmentType || ''), quantity: Number(item.quantity) || 0 }));
  if (!lines.some(line => line.garment && line.quantity > 0)) return Math.max(0, Number(record.pieceCount) || 0);
  return pickupPieces(lines, record.pickups || []).reduce((sum, line) => sum + line.remaining, 0);
}

/** Bundles whose clothes should be on the shop's shelves right now. */
export function clothesInShop(records: readonly LocalLaundryRecord[]): ShopAudit['clothes'] {
  return records
    .filter(record => record.workflowStage !== 'collected' && !record.pickupOnly)
    // Not yet fetched from the customer, or out with the rider: not in the shop.
    .filter(record => !['awaiting_pickup', 'out_for_delivery', 'delivered'].includes(String(record.runStatus || '')))
    .map(record => ({ ref: record.clientRef, tag: record.tagCode || '', customer: record.customerName || 'Customer', pieces: piecesHere(record), shelf: record.shelfLocation || undefined }))
    .filter(bag => bag.pieces > 0)
    .sort((a, b) => a.tag.localeCompare(b.tag, undefined, { numeric: true }));
}

export interface AuditStart {
  reason: ShopAuditReason;
  by: ShopAuditPerson;
  leaving?: ShopAuditPerson;
  takingOver?: ShopAuditPerson;
}

/** A fresh audit with everything the app expects filled in. */
export function startShopAudit(store: StoreData, start: AuditStart, laundry: readonly LocalLaundryRecord[] = [], now: Date = new Date()): ShopAudit {
  const at = now.toISOString();
  const isLaundry = resolveBusinessType(store) === 'laundry';
  const today = at.slice(0, 10);

  const products: ShopAudit['stock'] = (store.products || [])
    .filter(product => !product.isService && Number.isFinite(Number(product.quantity)))
    .map(product => ({ id: product.id, kind: 'product' as const, name: product.name, unit: product.unit, expected: Number(product.quantity) }));
  const supplies: ShopAudit['stock'] = (store.supplies || []).map(item => ({
    id: item.id, kind: 'supply' as const, name: item.name, unit: item.stockCount?.unit || item.unit,
    expected: supplyStock(item, store.expenses, laundry).balance,
  }));

  const owedToUs = (store.pendingPayments || [])
    .filter(debt => debt.status === 'pending' && Number(debt.balance) > 0)
    .map(debt => ({ id: debt.id, customer: debt.customerName || 'Customer', balance: money(Number(debt.balance)) }))
    .sort((a, b) => b.balance - a.balance);

  const weOwe: ShopAudit['weOwe'] = [];
  for (const bill of store.recurringBills || []) {
    if (bill.active && Number(bill.amount) > 0 && String(bill.nextDueDate || '').slice(0, 10) <= today) {
      weOwe.push({ id: `bill-${bill.id}`, label: `${bill.label} (due)`, amount: money(Number(bill.amount)) });
    }
  }
  for (const loan of store.loans || []) {
    if (loan.status === 'active' && Number(loan.amount) > 0) weOwe.push({ id: `loan-${loan.id}`, label: `Loan from ${loan.source}`, amount: money(Number(loan.amount)) });
  }
  const leaver = start.leaving?.staffId ? (store.staffMembers || []).find(member => member.id === start.leaving?.staffId) : undefined;
  if (leaver) {
    const pay = leavingPay(store, leaver, now.getTime());
    if (pay.total > 0) weOwe.push({ id: `pay-${leaver.id}`, label: `${leaver.name}'s pay to date`, amount: money(pay.total) });
  }

  const equipment: ShopAudit['equipment'] = [
    ...(store.laundryEquipment || []).filter(item => item.active).map(item => ({ id: `machine-${item.id}`, name: item.name })),
    ...(resolveBusinessType(store) === 'games' ? (store.games || []).map(game => ({ id: `game-${game.id}`, name: game.name })) : []),
    ...USUAL_THINGS.map(name => ({ id: `thing-${name.toLowerCase().replace(/\s+/g, '-')}`, name })),
  ];

  return {
    id: generateId(),
    reason: start.reason,
    startedAt: at,
    by: start.by,
    leaving: start.leaving,
    takingOver: start.takingOver,
    cash: { expected: expectedCash(store) },
    clothes: isLaundry ? clothesInShop(laundry) : [],
    stock: [...supplies, ...products],
    owedToUs,
    weOwe,
    equipment,
    signatures: [],
  };
}

/** The steps this audit has, in order. Steps with nothing in them are left out. */
export type AuditStep = 'cash' | 'clothes' | 'stock' | 'owed' | 'we_owe' | 'things';
export function auditSteps(audit: ShopAudit): AuditStep[] {
  const steps: AuditStep[] = ['cash'];
  if (audit.clothes.length) steps.push('clothes');
  if (audit.stock.length) steps.push('stock');
  if (audit.owedToUs.length) steps.push('owed');
  if (audit.weOwe.length) steps.push('we_owe');
  steps.push('things');
  return steps;
}

export const cashDifference = (audit: ShopAudit): number | null =>
  audit.cash.expected === null || audit.cash.counted === undefined ? null : money(audit.cash.counted - audit.cash.expected);

export const stockDifference = (line: ShopAudit['stock'][number]): number | null =>
  line.expected === null || line.counted === undefined ? null : Math.round((line.counted - line.expected) * 1000) / 1000;

/** Each thing that did not match, in words, for the result and the report. */
export function auditProblems(audit: ShopAudit): string[] {
  const problems: string[] = [];
  const cash = cashDifference(audit);
  if (cash) problems.push(`Cash ${naira(Math.abs(cash))} ${cash < 0 ? 'short' : 'over'}`);
  const missing = audit.clothes.filter(bag => bag.found === false);
  if (missing.length) problems.push(`${missing.length} ${missing.length === 1 ? 'bag' : 'bags'} of clothes missing`);
  const off = audit.stock.filter(line => stockDifference(line));
  if (off.length) problems.push(`${off.length} stock ${off.length === 1 ? 'item does' : 'items do'} not match`);
  const queried = audit.owedToUs.filter(debt => debt.queried);
  if (queried.length) problems.push(`${queried.length} ${queried.length === 1 ? 'debt' : 'debts'} queried`);
  const gone = audit.equipment.filter(thing => thing.here === false);
  if (gone.length) problems.push(`${gone.length} ${gone.length === 1 ? 'thing' : 'things'} not here`);
  return problems;
}

/** What is still not looked at. A count left blank is kept as not counted. */
export function auditUnchecked(audit: ShopAudit) {
  return {
    cash: audit.cash.counted === undefined,
    clothes: audit.clothes.filter(bag => bag.found === undefined).length,
    stock: audit.stock.filter(line => line.counted === undefined).length,
    things: audit.equipment.filter(thing => thing.here === undefined).length,
  };
}

/** Who must sign: both sides of a handover, or whoever did a spot check. */
export function signersNeeded(audit: ShopAudit): ShopAuditPerson[] {
  if (isLeaving(audit.reason)) return [audit.leaving, audit.takingOver].filter((person): person is ShopAuditPerson => !!person);
  return [audit.by];
}

/**
 * Whether this code is this person's own. The owner signs with the shop's
 * access code, a worker with their own PIN.
 */
export async function codeMatches(store: StoreData, person: ShopAuditPerson, code: string): Promise<boolean> {
  const typed = code.trim();
  if (!typed) return false;
  if (person.role === 'owner' && !person.staffId) return typed === String(store.accessCode || '');
  const member = (store.staffMembers || []).find(staff => staff.id === person.staffId);
  return staffPinMatches(store, member, typed);
}

/** People who can be named in an audit: the owner, then the team. */
export function auditPeople(store: StoreData): ShopAuditPerson[] {
  const owner: ShopAuditPerson = { name: 'Owner', role: 'owner' };
  return [owner, ...(store.staffMembers || []).map((member: StaffMember) => ({ name: member.name, role: member.role, staffId: member.id }))];
}

/**
 * The signed audit goes into the shop's records, newest first. With
 * applyCounts, what was counted becomes the shop's cash and stock figures.
 */
export function saveSignedAudit(store: StoreData, audit: ShopAudit, options: { applyCounts: boolean }, now: Date = new Date()): StoreData {
  const at = now.toISOString();
  const signed: ShopAudit = { ...audit, signedAt: at, countsApplied: options.applyCounts };
  let next: StoreData = { ...store, shopAudits: [signed, ...(store.shopAudits || []).filter(old => old.id !== audit.id)] };

  if (options.applyCounts) {
    if (runsATill(store) && audit.cash.counted !== undefined && cashDifference(audit)) {
      next = setActualBalance(next, { cash: audit.cash.counted, reason: 'Shop audit cash count', actorName: audit.by.name });
    }
    for (const line of audit.stock) {
      const difference = stockDifference(line);
      if (line.counted === undefined || line.counted < 0) continue;
      if (line.kind === 'supply') {
        // A supply's balance is worked out from its last count, so the count is simply the new start.
        next = { ...next, supplies: (next.supplies || []).map(item => item.id === line.id ? { ...item, stockCount: { quantity: line.counted!, at, unit: line.unit } } : item) };
        continue;
      }
      if (!difference) continue;
      next = {
        ...next,
        products: next.products.map(product => product.id === line.id ? { ...product, quantity: line.counted! } : product),
        stockCountAudits: [{ id: generateId(), date: at, expected: line.expected ?? 0, actual: line.counted, variance: difference, product: line.name }, ...(next.stockCountAudits || [])],
      };
      next = recordInventoryMovement(next, line.id, 'Adjustment', difference, audit.by.name, 'Shop audit');
    }
  }

  const problems = auditProblems(signed);
  const what = AUDIT_REASONS.find(reason => reason.id === audit.reason)?.label || 'Shop audit';
  return recordActivityLog(next, audit.by.name, audit.by.role,
    `Shop audit (${what}${audit.leaving ? `: ${audit.leaving.name}` : ''}) signed — ${problems.length ? problems.join(', ') : 'everything matched'}`);
}

/** The report, as plain text for WhatsApp. */
export function auditReportText(store: StoreData, audit: ShopAudit): string {
  const when = new Date(audit.signedAt || audit.startedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const what = AUDIT_REASONS.find(reason => reason.id === audit.reason)?.label || 'Shop audit';
  const lines = [`*${store.storeName} — Shop audit, ${when}*`, what];
  if (audit.leaving) lines.push(`Leaving: ${audit.leaving.name}`);
  if (audit.takingOver) lines.push(`Taking over: ${audit.takingOver.name}`);
  lines.push('');

  const cash = cashDifference(audit);
  if (audit.cash.counted !== undefined) {
    lines.push(`Cash counted: ${naira(audit.cash.counted)}${audit.cash.expected === null ? ' (first count)' : cash ? ` — ${naira(Math.abs(cash))} ${cash < 0 ? 'short' : 'over'}` : ' — matches'}`);
    if (audit.cash.note) lines.push(`  Why: ${audit.cash.note}`);
  } else lines.push('Cash: not counted');

  if (audit.clothes.length) {
    const missing = audit.clothes.filter(bag => bag.found === false);
    lines.push(`Clothes: ${audit.clothes.filter(bag => bag.found).length} of ${audit.clothes.length} bags here`);
    for (const bag of missing) lines.push(`  Missing: ${bag.tag} ${bag.customer}, ${bag.pieces} pcs${bag.note ? ` — ${bag.note}` : ''}`);
  }
  if (audit.stock.length) {
    const off = audit.stock.filter(line => stockDifference(line));
    const notCounted = audit.stock.filter(line => line.counted === undefined).length;
    lines.push(`Stock: ${off.length ? `${off.length} not matching` : 'all counted items match'}${notCounted ? `, ${notCounted} not counted` : ''}`);
    for (const line of off) lines.push(`  ${line.name}: should be ${line.expected}, counted ${line.counted}${line.note ? ` — ${line.note}` : ''}`);
  }
  if (audit.owedToUs.length) {
    lines.push(`Customers owe: ${naira(audit.owedToUs.reduce((sum, debt) => sum + debt.balance, 0))} (${audit.owedToUs.length})`);
    for (const debt of audit.owedToUs.filter(item => item.queried)) lines.push(`  Queried: ${debt.customer} ${naira(debt.balance)}${debt.note ? ` — ${debt.note}` : ''}`);
  }
  if (audit.weOwe.length) lines.push(`We owe: ${naira(audit.weOwe.reduce((sum, item) => sum + item.amount, 0))} (${audit.weOwe.map(item => item.label).join(', ')})`);
  const gone = audit.equipment.filter(thing => thing.here === false);
  lines.push(gone.length ? `Not here: ${gone.map(thing => `${thing.name}${thing.note ? ` (${thing.note})` : ''}`).join(', ')}` : 'Machines and keys: all here');
  lines.push('');
  for (const signature of audit.signatures) {
    lines.push(signature.signed ? `Signed: ${signature.name}` : `Not signed: ${signature.name}${signature.note ? ` — ${signature.note}` : ''}`);
  }
  return lines.join('\n');
}
