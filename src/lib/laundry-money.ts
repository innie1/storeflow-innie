import type { PaymentMethod, PendingPayment, Sale, StoreData, UndoReason, UndonePayment } from '@/types/store';
import { attribution } from '@/lib/recorded-by';
import { recordActivityLog } from '@/lib/activity-log';

/**
 * Money on a laundry bundle.
 *
 * Nothing here existed. Intake worked out a total and showed it, and that was
 * the end of it: no payment was ever captured, at drop-off or at collection,
 * and no sale was ever written. So a shop could take in forty bundles, hand
 * them all back, and the app would report revenue of nothing — and hold no
 * record of who still owed.
 *
 * Two rules shape all of this:
 *
 *   Money is booked when it changes hands, not when the work is promised or
 *   handed over. A deposit is revenue the day it is taken; the balance is
 *   revenue the day it is paid. That is true whether a shop takes everything
 *   up front, everything on collection, or something in between, so no shop
 *   has to be asked which it does.
 *
 *   What is still owed is owed to the shop, not to the laundry screen. An
 *   unpaid balance becomes an ordinary pending payment, so it shows up in
 *   Money Owed and in the outstanding totals beside every other debt.
 */

/** A shop can require part of the price at drop-off, so clothes are collected. */
export interface LaundryDepositRule {
  /** 0 means take whatever the customer offers, including nothing. */
  percent: number;
}

export function getLaundryDepositRule(store: StoreData): LaundryDepositRule {
  const raw = (store as any).laundryPricing?.depositPercent;
  const percent = Number(raw);
  if (!Number.isFinite(percent) || percent <= 0) return { percent: 0 };
  return { percent: Math.min(100, Math.round(percent)) };
}

export function setLaundryDepositRule(store: StoreData, percent: number): StoreData {
  const safe = Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : 0;
  return {
    ...store,
    laundryPricing: { ...((store as any).laundryPricing || {}), depositPercent: safe },
  } as StoreData;
}

/** The least a customer may pay at drop-off, rounded to whole naira. */
export function requiredDeposit(store: StoreData, total: number): number {
  const { percent } = getLaundryDepositRule(store);
  if (percent <= 0 || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(Math.round(total), Math.ceil((total * percent) / 100));
}

export interface LaundryPaymentInput {
  /** Identifies the bundle, so a later payment can find the same debt. */
  clientRef: string;
  tagCode: string;
  customerName: string;
  customerPhone?: string;
  serviceId: string;
  serviceName: string;
  /** Whose debt this is, by internal customer id. See PendingPayment. */
  customerId?: string;
  /** The whole price of the bundle, whatever has been paid so far. */
  total: number;
  /**
   * What the customer handed over right now. May be more than the amount due;
   * the difference is change and must never become revenue.
   */
  amountPaid: number;
  /** When the bundle is promised, so an unpaid balance has a due date. */
  promisedFor?: string;
  at?: string;
  /** Who received this money: whoever is signed in, or the worker it came from. */
  takenBy?: string;
  takenByRole?: string;
  takenById?: string;
  /** Money on a bundle already taken in, here or on another phone - never the taking-in. */
  laterPayment?: boolean;
  /** Cash or transfer, when the counter said. Left off when it did not. */
  method?: 'cash' | 'transfer';
}

const money = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

/**
 * One payment at the counter, separated into what was tendered, what belongs
 * to the job, and what must be handed back as change.
 */
export interface LaundryPaymentSettlement {
  tendered: number;
  applied: number;
  change: number;
  paidAfter: number;
  balance: number;
}

export function settleLaundryPayment(total: number, tendered: number, paidBefore = 0): LaundryPaymentSettlement {
  const safeTotal = money(Math.max(0, Number(total) || 0));
  const safePaidBefore = Math.min(safeTotal, money(Math.max(0, Number(paidBefore) || 0)));
  const safeTendered = money(Math.max(0, Number(tendered) || 0));
  const remaining = money(Math.max(0, safeTotal - safePaidBefore));
  const applied = money(Math.min(remaining, safeTendered));
  const paidAfter = money(Math.min(safeTotal, safePaidBefore + applied));
  const change = money(Math.max(0, safeTendered - applied));
  const balance = money(Math.max(0, safeTotal - paidAfter));

  return { tendered: safeTendered, applied, change, paidAfter, balance };
}

/**
 * What the customer physically handed over on the latest overpayment, so every
 * screen can show the same tender/change pair after the intake sheet closes.
 *
 * Existing records already keep this in the payment event note, so this also
 * works for bundles saved before this helper existed.
 */
export interface LaundryTenderSummary {
  tendered: number;
  applied: number;
  change: number;
  at: string;
}

export function laundryTenderSummary(store: StoreData, clientRefOrTag: string): LaundryTenderSummary | null {
  const key = String(clientRefOrTag || '').trim();
  if (!key) return null;
  const upper = key.toUpperCase();

  const entry = (store.pendingPayments || []).find(payment =>
    payment.id === `laundry-${key}`
    || (payment.items || []).some(item => String(item.productName || '').toUpperCase().includes(upper))
    || (payment.events || []).some(event => String(event.note || '').toUpperCase().includes(upper)),
  );
  if (!entry) return null;

  const events = [...(entry.events || [])].reverse();
  for (const event of events) {
    const note = String(event.note || '');
    const match = note.match(/₦([\d,]+(?:\.\d+)?)\s+tendered,\s*₦([\d,]+(?:\.\d+)?)\s+change/i);
    if (!match) continue;
    const tendered = money(Number(match[1].replace(/,/g, '')));
    const change = money(Number(match[2].replace(/,/g, '')));
    if (!(tendered > 0) || !(change > 0)) continue;
    return {
      tendered,
      applied: money(Number(event.amount) || Math.max(0, tendered - change)),
      change,
      at: event.date,
    };
  }

  return null;
}

/**
 * Records a payment against a bundle, and keeps the debt in step.
 *
 * Safe to call more than once for the same bundle: a second payment adds to
 * the first rather than replacing it, and the pending payment is settled and
 * closed once the whole price has been covered.
 */
export function recordLaundryPayment(store: StoreData, input: LaundryPaymentInput): StoreData {
  const total = money(input.total);
  const paying = money(input.amountPaid);
  const at = input.at || new Date().toISOString();
  if (total <= 0) return store;

  const pendingList = store.pendingPayments || [];
  const existing = pendingList.find(entry => entry.id === `laundry-${input.clientRef}`);
  const paidBefore = existing ? money(existing.paid) : 0;
  const settlement = settleLaundryPayment(total, paying, paidBefore);
  const paidNow = settlement.paidAfter;
  const actuallyTaken = settlement.applied;

  let next = store;

  if (actuallyTaken > 0) {
    const sale: Sale = {
      id: `laundry-${input.clientRef}-${at}`,
      productId: input.serviceId,
      productName: `${input.serviceName} · ${input.tagCode}`,
      quantity: 1,
      unitPrice: actuallyTaken,
      total: actuallyTaken,
      profit: actuallyTaken,
      date: at,
      pendingPaymentId: `laundry-${input.clientRef}`,
      channel: 'in_store',
      // Change given means cash, whatever was picked: nobody gives change on a transfer.
      ...(settlement.change > 0 || input.method
        ? (() => {
            const method = settlement.change > 0 ? 'cash' as const : input.method!;
            return {
              paymentMethod: method,
              paymentAllocation: method === 'cash' ? { cash: actuallyTaken, bank: 0 } : { cash: 0, bank: actuallyTaken },
            };
          })()
        : {}),
      ...attribution({ id: input.takenById, name: input.takenBy, role: input.takenByRole }),
    };
    next = { ...next, sales: [...(next.sales || []), sale] };
  }

  const balance = settlement.balance;
  const event = actuallyTaken > 0
    ? [{
        date: at,
        amount: actuallyTaken,
        ...(settlement.change > 0 ? { method: 'cash' as const } : input.method ? { method: input.method } : {}),
        ...(input.takenBy ? { takenBy: input.takenBy } : {}),
        ...(input.takenById ? { takenById: input.takenById } : {}),
        note: (settlement.change > 0
          ? `${input.tagCode} payment — ₦${settlement.tendered.toLocaleString()} tendered, ₦${settlement.change.toLocaleString()} change`
          : `${input.tagCode} payment`) + (input.takenBy ? ` (taken by ${input.takenBy})` : ''),
      }]
    : [];

  const entry: PendingPayment = {
    ...(existing?.takenInElsewhere || (!existing && input.laterPayment) ? { takenInElsewhere: true } : {}),
    id: `laundry-${input.clientRef}`,
    customerId: input.customerId || existing?.customerId,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    items: [{
      productId: input.serviceId,
      productName: `${input.serviceName} · ${input.tagCode}`,
      quantity: 1,
      unitPrice: total,
    }],
    total,
    paid: paidNow,
    balance,
    dueDate: input.promisedFor,
    // These are managed separately from the current counter receipt.
    ...(existing?.payBy !== undefined ? { payBy: existing.payBy } : {}),
    ...(existing?.undonePayments !== undefined ? { undonePayments: existing.undonePayments } : {}),
    createdAt: existing?.createdAt || at,
    status: balance <= 0 ? 'paid' : 'pending',
    events: [...(existing?.events || []), ...event],
  } as PendingPayment;

  const others = pendingList.filter(item => item.id !== entry.id);
  next = { ...next, pendingPayments: [...others, entry] };

  return next;
}

/** One lot of money received on a bundle, and who received it, when that was kept. */
export interface LaundryPaymentLine {
  amount: number;
  at: string;
  by?: string;
}

/**
 * Who received what on a bundle, oldest first.
 *
 * The person who takes the clothes in is often not the one who takes the money:
 * the shift has changed by collection. Read from this phone's own record and
 * from what the cloud said about the bundle (order.paid_by), since a worker's
 * phone only holds what it took itself. The same money can be in both, so an
 * amount at the same moment is one payment. Older payments kept the name only
 * in their note; those from before names were kept simply have none.
 */
export function laundryPaymentLines(store: StoreData, clientRef: string, order?: { paid_by?: unknown } | null): LaundryPaymentLine[] {
  const lines = new Map<string, LaundryPaymentLine>();
  const add = (amount: unknown, at: unknown, by: unknown) => {
    const value = money(Number(amount));
    const time = Date.parse(String(at));
    if (!(value > 0) || !Number.isFinite(time)) return;
    const name = String(by || '').trim();
    const key = `${value}|${time}`;
    const known = lines.get(key);
    if (known) {
      if (!known.by && name) known.by = name;
      return;
    }
    lines.set(key, { amount: value, at: new Date(time).toISOString(), ...(name ? { by: name } : {}) });
  };
  for (const line of (Array.isArray(order?.paid_by) ? order.paid_by : []) as { amount?: unknown; at?: unknown; by?: unknown }[]) {
    add(line?.amount, line?.at, line?.by);
  }
  const owed = (store.pendingPayments || []).find(entry => entry.id === `laundry-${clientRef}`);
  for (const event of owed?.events || []) {
    add(event.amount, event.date, event.takenBy || String(event.note || '').match(/\(taken by ([^)]+)\)/)?.[1]);
  }
  return [...lines.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** One payment this phone took on a bundle, named the same way every time it is read. */
export interface PaymentTakenHere {
  id: string;
  /** 'intake' is the bundle being taken in - with a deposit, or with nothing paid. */
  kind: 'intake' | 'payment';
  clientRef: string;
  amount: number;
  at: string;
  /** Cash or transfer, as tapped - sent along so the owner's phone knows too. */
  method?: 'cash' | 'transfer' | 'pos';
}

/** A method the cloud keeps: one of the three a payment can be taken by. */
function sentMethod(method: unknown): PaymentTakenHere['method'] {
  return method === 'cash' || method === 'transfer' || method === 'pos' ? method : undefined;
}

/** Every payment recorded on this phone, by bundle - the deposit at intake, then each one after. */
export function laundryPaymentsTakenHere(store: StoreData): PaymentTakenHere[] {
  const out: PaymentTakenHere[] = [];
  for (const owed of store.pendingPayments || []) {
    if (!String(owed.id || '').startsWith('laundry-')) continue;
    const clientRef = owed.id.slice('laundry-'.length);
    const events = owed.events || [];
    /*
     * The taking-in has one name per bundle, so only the phone that took the
     * bundle in may use it. A phone that first hears of a debt by taking money
     * on it - another phone took the bundle in, or this one lost its storage -
     * used to send that money under the same name, and the cloud, already
     * holding the taking-in at nothing paid, took it for a repeat.
     */
    const elsewhere = owed.takenInElsewhere === true;
    if (!elsewhere) {
      const atIntake = events.filter(event => event.date === owed.createdAt);
      const deposit = atIntake.reduce((sum, event) => sum + (Number(event.amount) || 0), 0);
      const method = sentMethod(atIntake.find(event => Number(event.amount) > 0)?.method);
      out.push({ id: `${owed.id}-in`, kind: 'intake', clientRef, amount: money(deposit), at: owed.createdAt, ...(method ? { method } : {}) });
    }
    for (const event of events) {
      if ((!elsewhere && event.date === owed.createdAt) || !(Number(event.amount) > 0)) continue;
      const method = sentMethod(event.method);
      out.push({ id: `${owed.id}-${Date.parse(event.date)}`, kind: 'payment', clientRef, amount: Number(event.amount), at: event.date, ...(method ? { method } : {}) });
    }
  }
  return out;
}

/**
 * What is still owed on a bundle a worker's phone got from the cloud.
 *
 * The cloud says what was paid so far, and which workers' payments that
 * already counts; anything this phone took that is not among them is added.
 * Null when the cloud knows nothing, so the phone's own figure stands.
 */
export function cloudBundleBalance(store: StoreData, clientRef: string, order: { total?: unknown; paid_so_far?: unknown; paid_ids?: unknown }): number | null {
  if (typeof order.paid_so_far !== 'number') return null;
  const counted = new Set(Array.isArray(order.paid_ids) ? order.paid_ids.map(String) : []);
  const notYetCounted = laundryPaymentsTakenHere(store)
    .filter(payment => payment.clientRef === clientRef && !counted.has(payment.id))
    .reduce((sum, payment) => sum + payment.amount, 0);
  return money(Math.max(0, (Number(order.total) || 0) - order.paid_so_far - notYetCounted));
}

/**
 * A bundle's price changed after intake: what the customer owes follows it.
 * What was paid stays paid; paid over the new price leaves nothing owed, and
 * the difference is the shop's to hand back. Unchanged when there is no debt
 * on this phone or the price is the same.
 */
export function repriceLaundryDebt(store: StoreData, clientRef: string, newTotal: number, serviceName?: string): StoreData {
  const id = `laundry-${clientRef}`;
  const entry = (store.pendingPayments || []).find(item => item.id === id);
  const total = money(Math.max(0, newTotal));
  if (!entry || money(entry.total) === total) return store;
  const balance = money(Math.max(0, total - money(entry.paid)));
  const repriced: PendingPayment = {
    ...entry,
    total,
    balance,
    status: balance <= 0 ? 'paid' : 'pending',
    items: (entry.items || []).map((item, index) => index === 0
      ? { ...item, unitPrice: total, ...(serviceName ? { productName: String(item.productName || '').replace(/^.*?(?= · )/, serviceName) } : {}) }
      : item),
  } as PendingPayment;
  return { ...store, pendingPayments: (store.pendingPayments || []).map(item => item.id === id ? repriced : item) };
}

/** What is still owed on a bundle, or 0 when it is settled or unknown. */
export function laundryBalance(store: StoreData, clientRef: string): number {
  const entry = (store.pendingPayments || []).find(item => item.id === `laundry-${clientRef}`);
  return entry ? money(entry.balance) : 0;
}

/** The last money recorded on a bundle on this phone, which is what an undo takes back. */
export interface LastLaundryPayment {
  amount: number;
  at: string;
  method?: PaymentMethod;
  takenBy?: string;
}

export function lastLaundryPayment(store: StoreData, clientRef: string): LastLaundryPayment | null {
  const entry = (store.pendingPayments || []).find(item => item.id === `laundry-${clientRef}`);
  const events = (entry?.events || []).filter(event => Number(event.amount) > 0);
  const last = events[events.length - 1];
  if (!last) return null;
  return {
    amount: money(Number(last.amount)),
    at: last.date,
    ...(last.method ? { method: last.method } : {}),
    ...(last.takenBy ? { takenBy: last.takenBy } : {}),
  };
}

/**
 * Takes back the last payment recorded on a bundle: a Cash or Transfer tapped
 * by mistake, or the wrong amount.
 *
 * The money comes out of the takings (its sale goes) and goes back onto what
 * the customer owes, so the bundle reads exactly as it did before the tap.
 * Only the last one, so payments are always undone in the order they were
 * taken and nothing in the middle can go missing. Written to the activity log,
 * because money that disappears without a trace is the thing a shop owner most
 * needs to be able to see.
 */
export function undoLaundryPayment(store: StoreData, clientRef: string, by?: { name?: string; role?: string }): StoreData {
  const id = `laundry-${clientRef}`;
  const entry = (store.pendingPayments || []).find(item => item.id === id);
  if (!entry) return store;
  const events = entry.events || [];
  let index = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (Number(events[i].amount) > 0) { index = i; break; }
  }
  if (index < 0) return store;
  return removeLaundryPayment(store, entry, index, by);
}

/**
 * Undo one payment from Reports, leaving every other payment on the bundle.
 * The undone payment is kept on the bundle (undonePayments) with who undid it
 * and why, so Reports can still show it, crossed out.
 */
export function reverseLaundryPayment(store: StoreData, saleId: string, by?: { name?: string; role?: string }, reason: UndoReason = 'Other', at: Date = new Date()): StoreData {
  const sale = (store.sales || []).find(item => item.id === saleId);
  if (!sale?.pendingPaymentId?.startsWith('laundry-')) return store;
  const entry = (store.pendingPayments || []).find(item => item.id === sale.pendingPaymentId);
  if (!entry || entry.status === 'written_off') return store;
  const matchingSales = store.sales.filter(item => item.pendingPaymentId === entry.id && Date.parse(item.date) === Date.parse(sale.date) && money(item.total) === money(sale.total));
  const events = (entry.events || []).filter(event => Date.parse(event.date) === Date.parse(sale.date) && money(event.amount) === money(sale.total));
  if (matchingSales.length !== 1 || events.length !== 1 || sale.total <= 0) return store;
  return removeLaundryPayment(store, entry, (entry.events || []).indexOf(events[0]), by, sale, { reason, at });
}

function removeLaundryPayment(store: StoreData, entry: PendingPayment, index: number, by?: { name?: string; role?: string }, selected?: Sale, why?: { reason: UndoReason; at: Date }): StoreData {
  const id = entry.id;
  const events = entry.events || [];
  const event = events[index];
  const amount = money(Number(event.amount));
  const sales = store.sales || [];
  const sale = selected || sales.find(item => item.pendingPaymentId === id && Date.parse(item.date) === Date.parse(event.date) && money(item.total) === amount);
  const nextSales = sale ? sales.filter(item => item.id !== sale.id) : sales;

  const paid = money(Math.max(0, money(entry.paid) - amount));
  const balance = money(Math.max(0, money(entry.total) - paid));
  const undone: PendingPayment = {
    ...entry,
    paid,
    balance,
    status: balance <= 0 ? 'paid' : 'pending',
    events: events.filter((_, i) => i !== index),
    ...(why ? { undonePayments: [...(entry.undonePayments || []), {
      ...(sale ? { saleId: sale.id, productName: sale.productName } : {}),
      date: event.date,
      amount,
      ...(sale?.paymentMethod || event.method ? { method: sale?.paymentMethod || event.method } : {}),
      ...(event.takenBy || sale?.recordedByName ? { takenBy: event.takenBy || sale?.recordedByName } : {}),
      undoneAt: why.at.toISOString(),
      undoneBy: by?.name || 'Owner',
      undoneByRole: by?.role || 'owner',
      reason: why.reason,
    } satisfies UndonePayment] } : {}),
  } as PendingPayment;

  const tag = String(entry.items?.[0]?.productName || '').split(' · ').pop() || id.slice(8, 16).toUpperCase();
  // Money Owed explicitly posts to the drawer/bank and customer debt.
  // Laundry counter receipts, including worker receipts, only post the sale.
  const allocation = event.allocation && !sale?.id.startsWith('laundry-') ? event.allocation : undefined;
  const next: StoreData = {
    ...store,
    ...(allocation ? {
      cashBalance: money((store.cashBalance || 0) - allocation.cash),
      bankBalance: money((store.bankBalance || 0) - allocation.bank),
      customers: (store.customers || []).map(customer => customer.id === entry.customerId
        ? { ...customer, outstandingDebt: money(customer.outstandingDebt + balance - entry.balance) }
        : customer),
    } : {}),
    sales: nextSales,
    pendingPayments: (store.pendingPayments || []).map(item => item.id === id ? undone : item),
  };
  return recordActivityLog(next, by?.name || 'Owner', by?.role || 'owner', `Undid a ₦${amount.toLocaleString()} payment on ${tag}${why ? ` · ${why.reason}` : ''}`);
}

/**
 * One payment made two ways: some in cash, the rest by transfer.
 *
 * A customer hands over ₦2,000 and sends ₦3,000. Booked as one payment it had
 * to be all cash or all transfer, so the drawer and the bank never matched
 * what the books said. It is booked as two payments a moment apart - the
 * transfer, then the cash - each with its own method, so cash and bank each
 * get their part and everything that reads payments (the owner's phone, the
 * cloud, Undo) sees two ordinary payments.
 *
 * Transfer first, and never more than is due: change can only be given from
 * cash, so the cash part comes last and any overpayment is change from it.
 */
export function recordSplitLaundryPayment(
  store: StoreData,
  input: Omit<LaundryPaymentInput, 'amountPaid' | 'method'> & { cash: number; transfer: number },
): StoreData {
  const { cash: cashIn, transfer: transferIn, ...rest } = input;
  const at = input.at || new Date().toISOString();
  const total = money(input.total);
  const existing = (store.pendingPayments || []).find(entry => entry.id === `laundry-${input.clientRef}`);
  const due = money(Math.max(0, total - (existing ? money(existing.paid) : 0)));
  const transfer = money(Math.min(due, Math.max(0, Number(transferIn) || 0)));
  const cash = money(Math.max(0, Number(cashIn) || 0));

  let next = store;
  if (transfer > 0) next = recordLaundryPayment(next, { ...rest, at, amountPaid: transfer, method: 'transfer' });
  if (cash > 0 || transfer <= 0) {
    const cashAt = transfer > 0 ? new Date(Date.parse(at) + 1).toISOString() : at;
    next = recordLaundryPayment(next, { ...rest, at: cashAt, amountPaid: cash, method: 'cash' });
  }
  return next;
}

/** Whether a cash and transfer split adds up: the transfer can never be more than is due. */
export function checkSplit(due: number, paidNow: number, cash: number): { transfer: number; error: string | null } {
  const safeDue = money(Math.max(0, Number(due) || 0));
  const safePaid = money(Math.max(0, Number(paidNow) || 0));
  const safeCash = money(Math.max(0, Number(cash) || 0));
  if (safeCash > safePaid) return { transfer: 0, error: 'The cash part is more than was paid.' };
  const transfer = money(safePaid - safeCash);
  if (transfer > safeDue) return { transfer, error: `Transfer can't be more than ₦${safeDue.toLocaleString()}. Change is given from cash.` };
  return { transfer, error: null };
}

/**
 * The customer took the clothes back before the work was done.
 *
 * The bundle is priced at what the shop keeps for work already done (often
 * nothing), so nothing is left to collect, and anything paid over that goes
 * back to the customer today as a refund line in the takings, out of the cash
 * or the bank. The earlier payments stay as they were: the record is kept.
 */
export function takeBackLaundry(
  store: StoreData,
  input: { clientRef: string; tagCode: string; serviceName: string; keep: number; refundFrom: 'cash' | 'bank'; by?: { id?: string; name?: string; role?: string } },
): StoreData {
  const id = `laundry-${input.clientRef}`;
  const keep = money(Math.max(0, input.keep));
  const entry = (store.pendingPayments || []).find(item => item.id === id);
  const paid = entry ? money(entry.paid) : 0;
  const refund = money(Math.max(0, paid - keep));
  let next = repriceLaundryDebt(store, input.clientRef, keep);
  if (refund > 0) {
    const at = new Date().toISOString();
    const sale: Sale = {
      id: `laundry-${input.clientRef}-takeback-${at}`,
      productId: '',
      productName: `${input.serviceName} · ${input.tagCode} (Taken back)`,
      quantity: -1, unitPrice: refund, total: -refund, profit: -refund, date: at,
      returnReason: 'Customer took it back',
      paymentMethod: input.refundFrom === 'bank' ? 'transfer' : 'cash',
      paymentAllocation: input.refundFrom === 'bank' ? { cash: 0, bank: -refund } : { cash: -refund, bank: 0 },
      channel: 'in_store',
      ...attribution(input.by || {}),
    };
    next = {
      ...next,
      sales: [...(next.sales || []), sale],
      pendingPayments: (next.pendingPayments || []).map(item => item.id === id ? {
        ...item, paid: keep, balance: 0, status: 'paid',
        events: [...(item.events || []), { date: at, amount: -refund, note: `${input.tagCode} refund, customer took it back` }],
      } as PendingPayment : item),
    };
  }
  const who = input.by?.name || 'Owner';
  return recordActivityLog(next, who, input.by?.role || 'owner',
    `${input.tagCode} taken back by the customer${refund > 0 ? ` · ₦${refund.toLocaleString()} given back` : ''}${keep > 0 ? ` · ₦${keep.toLocaleString()} kept for work done` : ''}`);
}
