import { format } from 'date-fns';
import { Receipt, Wallet, X } from 'lucide-react';
import type { Expense, Sale, StoreData } from '@/types/store';
import ScrollLock from '@/components/ScrollLock';
import { recordedByLabel } from '@/lib/recorded-by';
import { paymentMethodLabel, saleCode, type LaundrySaleDetail } from '@/lib/laundry-sale';

/**
 * What one line on the Sales page is, in full.
 *
 * The list has room for a name, an amount and a time. Tapping a line opened
 * the receipt straight away for a sale and did nothing for an expense, so the
 * only way to see who paid, how, and what was still owed was a receipt meant
 * for the customer. This says it plainly first; the receipt is one tap on.
 */

const naira = (value: number) => `₦${Math.round(Number(value) || 0).toLocaleString()}`;
const when = (at: string) => {
  const time = new Date(at);
  return Number.isFinite(time.getTime()) ? format(time, 'EEE d MMM yyyy, h:mm a') : '—';
};

function Row({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: 'good' | 'warn' }) {
  const colour = tone === 'good' ? 'text-success' : tone === 'warn' ? 'text-warning' : 'text-foreground';
  return (
    <div className="flex items-start justify-between gap-3 py-2 border-b border-border/50 last:border-0">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={`text-sm text-right ${strong ? 'font-display font-bold' : 'font-medium'} ${colour}`}>{value}</span>
    </div>
  );
}

export type HistorySheetItem =
  | { kind: 'laundry'; sale: Sale; detail: LaundrySaleDetail }
  | { kind: 'sale'; sales: Sale[] }
  | { kind: 'expense'; expense: Expense };

interface Props {
  store: StoreData;
  item: HistorySheetItem;
  onClose: () => void;
  /** Opens the customer's receipt, where it can be printed or sent on WhatsApp. */
  onReceipt?: () => void;
  correction?: { label: string; onClick: () => void };
  /** Take back part of one line, leaving the rest of the sale as it was. */
  onReturn?: (sale: Sale) => void;
}

export default function HistoryEntrySheet({ item, onClose, onReceipt, correction, onReturn }: Props) {
  let title = '';
  let subtitle = '';
  let rows: React.ReactNode = null;

  if (item.kind === 'laundry') {
    const d = item.detail;
    title = `Payment · ${d.code}`;
    subtitle = d.serviceName;
    rows = (
      <>
        <Row label="Customer" value={d.customerName} strong />
        {d.customerPhone && <Row label="Phone" value={d.customerPhone} />}
        <Row label="Paid now" value={`${naira(d.amount)} · ${paymentMethodLabel(d.method)}`} strong tone="good" />
        {d.total > 0 && <Row label="Bundle total" value={naira(d.total)} />}
        {d.total > 0 && <Row label="Paid before this" value={naira(d.paidBefore)} />}
        {d.total > 0 && (
          <Row
            label="Left to pay after this"
            value={d.owedAfter > 0 ? naira(d.owedAfter) : 'Fully paid'}
            strong
            tone={d.owedAfter > 0 ? 'warn' : 'good'}
          />
        )}
        {d.total > 0 && d.owedNow !== d.owedAfter && (
          <Row label="Still owed today" value={d.owedNow > 0 ? naira(d.owedNow) : 'Fully paid'} tone={d.owedNow > 0 ? 'warn' : 'good'} />
        )}
        {d.pieceCount ? <Row label="Clothes" value={`${d.pieceCount} piece${d.pieceCount === 1 ? '' : 's'}${d.garmentSummary ? ` · ${d.garmentSummary}` : ''}`} /> : null}
        {d.promisedFor && <Row label="Ready by" value={when(d.promisedFor)} />}
        <Row label="Money taken by" value={d.takenBy || 'Not recorded'} />
        <Row label="When" value={when(d.at)} />
      </>
    );
  } else if (item.kind === 'sale') {
    const sales = item.sales;
    const first = sales[0];
    const total = sales.reduce((sum, s) => sum + s.total, 0);
    const before = sales.reduce((sum, s) => sum + s.quantity * s.unitPrice, 0);
    title = sales.length === 1 ? first.productName : `Sale · ${sales.length} items`;
    subtitle = `Receipt ${saleCode(first)}`;
    rows = (
      <>
        {sales.map(s => (
          <div key={s.id}>
            <Row label={`${s.quantity} × ${s.productName}`} value={naira(s.total)} />
            {s.returnReason && <p className="px-4 -mt-1 text-xs text-muted-foreground">Why: {s.returnReason}</p>}
            {onReturn && !s.returnOf && !s.pendingPaymentId && (
              <button type="button" onClick={() => onReturn(s)} className="mx-4 -mt-1 mb-1 min-h-8 text-xs font-bold text-primary">Take back</button>
            )}
          </div>
        ))}
        {before > total && <Row label="Discount" value={`−${naira(before - total)}`} />}
        <Row label="Total" value={naira(total)} strong tone="good" />
        <Row label="Paid by" value={paymentMethodLabel(first.paymentMethod)} />
        {(first.changeGiven || 0) > 0 && <Row label="Cash given / change" value={`${naira(first.amountTendered || 0)} / ${naira(first.changeGiven || 0)}`} />}
        <Row label="Sold by" value={recordedByLabel(first) || 'Not recorded'} />
        <Row label="When" value={when(first.date)} />
      </>
    );
  } else {
    const e = item.expense;
    title = e.category;
    subtitle = 'Money spent';
    rows = (
      <>
        <Row label="Amount" value={`−${naira(e.amount)}`} strong tone="warn" />
        {e.note && <Row label="What for" value={e.note} />}
        {e.paidTo && <Row label="Paid to" value={e.paidTo} />}
        {e.paidFrom && <Row label="Paid from" value={e.paidFrom === 'bank' ? 'Bank' : e.paidFrom === 'wallet' ? 'Wallet' : 'Cash'} />}
        <Row label="Entered by" value={e.recordedBy?.name || 'Not recorded'} />
        <Row label="When" value={when(e.date)} />
      </>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center p-3 animate-fade-in"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <ScrollLock />
      <div className="w-full max-w-md bg-card border border-border rounded-2xl shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="p-4 border-b border-border flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-surface-2 flex items-center justify-center text-muted-foreground shrink-0">
              {item.kind === 'expense' ? <Receipt className="w-4 h-4" /> : <Wallet className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <h3 className="font-display font-bold text-foreground truncate">{title}</h3>
              <p className="text-[11px] text-muted-foreground truncate">{subtitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-lg bg-surface-2 text-muted-foreground hover:text-foreground flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-4 py-2 max-h-[60vh] overflow-y-auto">{rows}</div>
        {correction && (
          <button type="button" onClick={correction.onClick} className="mx-4 my-2 min-h-10 rounded-lg px-2 text-sm font-bold text-destructive">
            {correction.label}
          </button>
        )}
        <div className="p-4 pt-2 grid grid-cols-2 gap-2">
          {onReceipt && item.kind !== 'expense' ? (
            <button
              onClick={onReceipt}
              className="p-3 rounded-xl bg-primary text-primary-foreground font-display font-bold text-sm"
            >
              Receipt &amp; WhatsApp
            </button>
          ) : <span />}
          <button
            onClick={onClose}
            className="p-3 rounded-xl bg-surface-2 border border-border text-foreground font-display font-semibold text-sm"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
