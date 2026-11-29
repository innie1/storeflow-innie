import type { PendingPayment, Sale, StoreData } from '@/types/store';

/**
 * A laundry payment, read as the bundle it was paid on.
 *
 * A payment on a bundle is written as a sale named "Full Service · 8MWWMG"
 * for the amount paid, one of them. Read as a shop sale, the list and the
 * receipt said "1 × ₦2,500" as if that were the price, cut the code to
 * "#LAUNDRY-" (the first eight letters of every laundry sale's id), and never
 * said what the bundle cost or what is still owed on it. This is the bundle
 * behind the payment: its code, its customer, its total, and what had been
 * paid on it by the end of this payment.
 */

export interface LaundryBundleBits {
  pieceCount?: number;
  garmentSummary?: string;
  promisedFor?: string;
  customerPhone?: string;
  tagCode?: string;
}

export interface LaundrySaleDetail {
  clientRef: string;
  /** The code on the ticket and the tags, e.g. 8MWWMG. */
  code: string;
  serviceName: string;
  customerName: string;
  customerPhone?: string;
  /** This payment. */
  amount: number;
  at: string;
  method?: 'cash' | 'transfer';
  takenBy?: string;
  /** What the bundle costs. 0 when this phone no longer has its Money Owed line. */
  total: number;
  /** Paid on the bundle before this payment. */
  paidBefore: number;
  /** Paid on the bundle by the end of this payment. */
  paidAfter: number;
  /** Left to pay once this payment was taken. */
  owedAfter: number;
  /** Left to pay today, which later payments may have brought down. */
  owedNow: number;
  pieceCount?: number;
  garmentSummary?: string;
  promisedFor?: string;
}

const money = (value: unknown) => Math.round((Number(value) || 0) * 100) / 100;

/** The bundle a laundry sale was paid on, or null for any other sale. */
export function laundryRefOf(sale: Pick<Sale, 'id' | 'pendingPaymentId'> | null | undefined): string | null {
  const owed = String(sale?.pendingPaymentId || '');
  if (owed.startsWith('laundry-') && owed.length > 'laundry-'.length) return owed.slice('laundry-'.length);
  return null;
}

/** "Full Service · 8MWWMG" → the service and the code. */
export function splitLaundryName(productName: string): { serviceName: string; code: string } {
  const name = String(productName || '').trim();
  const at = name.lastIndexOf(' · ');
  if (at < 0) return { serviceName: name || 'Laundry', code: '' };
  return { serviceName: name.slice(0, at).trim() || 'Laundry', code: name.slice(at + 3).trim().toUpperCase() };
}

/**
 * The short code a sale is known by on the list and the receipt.
 *
 * A laundry payment is known by its bundle's code. Any other sale keeps the
 * first eight letters of its checkout, as before.
 */
export function saleCode(sale: Pick<Sale, 'id' | 'transactionId' | 'pendingPaymentId' | 'productName'>): string {
  if (laundryRefOf(sale)) {
    const { code } = splitLaundryName(sale.productName);
    if (code) return code;
    return String(laundryRefOf(sale)).slice(0, 8).toUpperCase();
  }
  return String(sale.transactionId || sale.id || '').slice(0, 8).toUpperCase();
}

function methodOf(value: unknown): 'cash' | 'transfer' | undefined {
  if (value === 'cash') return 'cash';
  if (value === 'transfer' || value === 'pos' || value === 'bank') return 'transfer';
  return undefined;
}

export function laundrySaleDetail(store: StoreData, sale: Sale, bundle?: LaundryBundleBits | null): LaundrySaleDetail | null {
  const clientRef = laundryRefOf(sale);
  if (!clientRef) return null;
  const { serviceName, code } = splitLaundryName(sale.productName);
  const owed: PendingPayment | undefined = (store.pendingPayments || []).find(entry => entry.id === `laundry-${clientRef}`);
  const at = sale.date;
  const time = Date.parse(at);
  const amount = money(sale.total);

  const total = money(owed?.total);
  const events = (owed?.events || []).filter(event => money(event.amount) > 0);
  // This payment is the event at its own moment; every one before it was paid before.
  const paidBefore = money(events
    .filter(event => Date.parse(event.date) < time)
    .reduce((sum, event) => sum + money(event.amount), 0));
  const paidAfter = total > 0 ? Math.min(total, money(paidBefore + amount)) : money(paidBefore + amount);
  const owedAfter = total > 0 ? Math.max(0, money(total - paidAfter)) : 0;
  const owedNow = owed ? Math.max(0, money(owed.balance)) : 0;

  const event = events.find(entry => Date.parse(entry.date) === time);
  const takenBy = String(sale.recordedByName || event?.takenBy || String(event?.note || '').match(/\(taken by ([^)]+)\)/)?.[1] || '').trim();
  const method = methodOf(sale.paymentMethod) || methodOf(event?.method);

  return {
    clientRef,
    code: code || String(bundle?.tagCode || clientRef.slice(0, 8)).toUpperCase(),
    serviceName,
    customerName: String(owed?.customerName || '').trim() || 'Walk-in Customer',
    ...(String(owed?.customerPhone || bundle?.customerPhone || '').trim() ? { customerPhone: String(owed?.customerPhone || bundle?.customerPhone).trim() } : {}),
    amount,
    at,
    ...(method ? { method } : {}),
    ...(takenBy ? { takenBy } : {}),
    total,
    paidBefore,
    paidAfter,
    owedAfter,
    owedNow,
    ...(bundle?.pieceCount ? { pieceCount: bundle.pieceCount } : {}),
    ...(bundle?.garmentSummary ? { garmentSummary: bundle.garmentSummary } : {}),
    ...(bundle?.promisedFor || owed?.dueDate ? { promisedFor: bundle?.promisedFor || owed?.dueDate } : {}),
  };
}

/** How a payment was made, in the shop's words. */
export function paymentMethodLabel(method: unknown): string {
  if (method === 'cash') return 'Cash';
  if (method === 'transfer' || method === 'bank') return 'Transfer';
  if (method === 'pos') return 'POS';
  if (method === 'credit') return 'On credit';
  if (method === 'split' || method === 'mixed') return 'Cash + transfer';
  return 'Not recorded';
}

/** The bundle's own record, by its reference or else its code. */
export function findBundleBits(
  records: { clientRef: string; tagCode?: string; pieceCount?: number; garmentSummary?: string; promisedFor?: string; customerPhone?: string }[],
  clientRef: string,
  code?: string,
): LaundryBundleBits | null {
  const upper = String(code || '').toUpperCase();
  const record = records.find(item => item.clientRef === clientRef)
    || (upper ? records.find(item => String(item.tagCode || '').toUpperCase() === upper) : undefined);
  if (!record) return null;
  return {
    ...(record.pieceCount ? { pieceCount: record.pieceCount } : {}),
    ...(record.garmentSummary ? { garmentSummary: record.garmentSummary } : {}),
    ...(record.promisedFor ? { promisedFor: record.promisedFor } : {}),
    ...(record.customerPhone ? { customerPhone: record.customerPhone } : {}),
    ...(record.tagCode ? { tagCode: record.tagCode } : {}),
  };
}
