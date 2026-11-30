import { useMemo, useState } from 'react';
import { ArrowLeft, CalendarDays, ChevronDown, Copy, MessageCircle, Share2 } from 'lucide-react';
import type { StoreData } from '@/types/store';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { shopLaundryRecords } from '@/lib/shop-laundry';
import { normalizeWhatsAppPhone } from '@/lib/laundry-whatsapp';
import { reportTotals, reportWindow, workerReport, workerReportMessage, type ReportDetail, type ReportPerson, type ReportRange } from '@/lib/worker-report';
import { dayKey } from '@/lib/day-records';
import DateField from '@/components/DateField';
import ScrollLock from '@/components/ScrollLock';
import { showToast } from '@/components/Toast';
import WorkerOrderDays from '@/components/staff/WorkerOrderDays';

const RANGES: [ReportRange, string][] = [
  ['this-week', 'This week'],
  ['last-week', 'Last week'],
  ['this-month', 'This month'],
  ['custom', 'Pick dates'],
];

/** Past this a WhatsApp link can be cut off on some phones, so the phone's own share sheet is used. */
const LONG_FOR_A_LINK = 1800;

/**
 * One person's report for a stretch they choose, ready to send on WhatsApp.
 *
 * The worker opens it from her home screen and sends it to the shop; the owner
 * opens it from the staff list and can send it to the worker. Summary sends
 * the totals; Full breakdown adds the order details under the same totals.
 */
export default function WorkerReportSheet({ store, person, sendTo, onClose, ordersByDay = false }: {
  store: StoreData;
  person: ReportPerson;
  /** Whose WhatsApp it opens, and what the button says. No phone opens the contact picker. */
  sendTo: { phone?: string; label: string };
  onClose: () => void;
  ordersByDay?: boolean;
}) {
  const version = useShopLaundryVersion();
  const [range, setRange] = useState<ReportRange>('this-week');
  const [detail, setDetail] = useState<ReportDetail>('summary');
  const [view, setView] = useState(ordersByDay ? 'orders' : 'summary');
  const [sharing, setSharing] = useState(false);
  const today = dayKey(new Date());
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);

  const bundles = useMemo(() => {
    let bundles: ReturnType<typeof shopLaundryRecords> = [];
    try { bundles = shopLaundryRecords(String(store.accessCode || '')); } catch { /* none readable */ }
    return bundles;
  }, [store.accessCode, version]);
  const report = useMemo(() => workerReport(store, bundles, person, reportWindow(range, Date.now(), { from, to })), [store, bundles, person, range, from, to]);
  const message = sharing ? workerReportMessage(store, report, detail) : '';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      showToast('Report copied. Paste it anywhere.');
    } catch {
      showToast('Could not copy on this phone', 'error');
    }
  };

  const send = async () => {
    if (message.length > LONG_FOR_A_LINK && typeof navigator.share === 'function') {
      try { await navigator.share({ text: message }); return; } catch { /* closed the share sheet, or it failed: fall back to the link */ }
    }
    const phone = normalizeWhatsAppPhone(sendTo.phone || '');
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, '_blank', 'noopener');
  };

  const choice = (active: boolean) =>
    'min-h-10 rounded-lg px-2 text-sm font-bold ' + (active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground');

  return (
    <div className="fixed inset-0 z-[70] flex justify-center bg-background/85 sm:items-center" onClick={onClose}>
      <ScrollLock />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Report for ${person.name}`}
        data-worker-report
        className="flex min-h-0 w-full max-w-md flex-col bg-background sm:max-h-[92dvh] sm:rounded-2xl sm:border sm:border-border"
        onClick={event => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
          <button type="button" onClick={sharing ? () => setSharing(false) : onClose} aria-label="Back" className="grid h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-surface-2">
            <ArrowLeft className="h-5 w-5" />
          </button>
          <h3 className="min-w-0 break-words font-display text-xl font-bold">{sharing ? 'Share report' : `${person.name}’s activity`}</h3>
        </header>

        <div key={sharing ? 'share' : view} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {!sharing ? (
            <>
              <div className="relative flex min-h-12 items-center gap-2 rounded-xl border border-border bg-card px-3">
                <CalendarDays className="h-4 w-4 shrink-0 text-muted-foreground" />
                <span aria-hidden="true" className="min-w-0 flex-1 text-sm font-semibold">{RANGES.find(([id]) => id === range)?.[1]} · {report.window.label}</span>
                <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                <select
                  aria-label="Report period"
                  className="absolute inset-0 w-full cursor-pointer opacity-0"
                  value={range}
                  onChange={event => setRange(event.target.value as ReportRange)}
                >
                  {RANGES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </div>
              {range === 'custom' && (
                <div className="grid grid-cols-2 gap-2" data-report-dates>
                  <DateField value={from} onChange={value => setFrom(value || today)} max={today} placeholder="From" ariaLabel="From" />
                  <DateField value={to} onChange={value => setTo(value || today)} max={today} placeholder="To" ariaLabel="To" />
                </div>
              )}
              {ordersByDay && (
                <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-card p-1" aria-label="Activity view" role="group">
                  <button type="button" aria-pressed={view === 'orders'} className={choice(view === 'orders')} onClick={() => setView('orders')}>Orders by day</button>
                  <button type="button" aria-pressed={view === 'summary'} className={choice(view === 'summary')} onClick={() => setView('summary')}>Summary</button>
                </div>
              )}
              {view === 'orders' ? (
                <WorkerOrderDays key={`${range}/${from}/${to}`} report={report} bundles={bundles} />
              ) : report.empty ? (
                <p className="text-sm text-muted-foreground">Nothing recorded under {person.name}'s name in this period.</p>
              ) : (
                <div className="divide-y divide-border rounded-xl border border-border bg-card" data-report-totals>
                  {reportTotals(report).map(total => (
                    <section key={total.key} className="space-y-1 p-3">
                      <h4 className="text-xs font-semibold text-muted-foreground">{total.heading}</h4>
                      <p className="font-display text-sm font-bold">{total.line}</p>
                      {total.extra?.map(line => <p key={line} className="text-xs text-muted-foreground">{line}</p>)}
                    </section>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-card p-1" role="group" aria-label="Report format">
                <button type="button" aria-pressed={detail === 'summary'} className={choice(detail === 'summary')} onClick={() => setDetail('summary')}>Summary</button>
                <button type="button" aria-pressed={detail === 'full'} className={choice(detail === 'full')} onClick={() => setDetail('full')}>Full breakdown</button>
              </div>
              <pre className="whitespace-pre-wrap break-words rounded-xl border border-border bg-card p-3 font-sans text-sm" data-report-message>
                {message.split('\n').map((line) => {
                  const heading = /^\*([^*]+)\*(.*)$/.exec(line);
                  return heading ? <span key={line}><strong>{heading[1]}</strong>{heading[2]}{'\n'}</span> : line + '\n';
                })}
              </pre>
            </>
          )}
        </div>

        <footer className="shrink-0 border-t border-border px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {sharing ? (
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <button type="button" onClick={() => void send()} className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground">
                <MessageCircle className="h-4 w-4" /> {sendTo.label}
              </button>
              <button type="button" onClick={() => void copy()} className="flex h-12 items-center justify-center gap-2 rounded-xl border border-border px-4 text-sm font-bold">
                <Copy className="h-4 w-4" /> Copy
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setSharing(true)} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-primary text-sm font-bold text-primary">
              <Share2 className="h-4 w-4" /> Share report
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
