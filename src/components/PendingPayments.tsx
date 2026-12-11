import { useMemo, useState, useEffect } from 'react';
import { StoreData, PendingPayment, PaymentMethod } from '@/types/store';
import { addPaymentToPending, deletePendingPayment, getPendingSummary, setPendingPayBy } from '@/lib/store-data';
import { getRepaymentInsights, CustomerRepaymentInsight } from '@/lib/manager-intel';
import { showToast } from '@/components/Toast';
import ConfirmModal from '@/components/ConfirmModal';
import ScrollLock from '@/components/ScrollLock';

interface Props { store: StoreData; onUpdate: (s: StoreData) => void; currentUser?: { id?: string; name?: string; role?: string } | null; }

/** The pay-by day as the date box shows it, 2026-12-05, on this phone's calendar. */
function toDateBox(iso?: string): string {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}

/** Midnight on the day picked, or nothing when the box was cleared. */
function fromDateBox(value: string): string | null {
  const [year, month, day] = value.split('-').map(Number);
  return year && month && day ? new Date(year, month - 1, day).toISOString() : null;
}

/** Whole days to that day: 0 today, -2 two days late. */
function daysTo(iso?: string): number | null {
  if (!iso) return null;
  const at = new Date(iso); at.setHours(0, 0, 0, 0);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((at.getTime() - today.getTime()) / 86400000);
}

const SHORT_DAY = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

function daysFromNow(iso?: string) {
  if (!iso) return null;
  const diff = Math.round((new Date(iso).getTime() - Date.now()) / 86400000);
  return diff;
}

export default function PendingPayments({ store, onUpdate, currentUser }: Props) {
  const summary = useMemo(() => getPendingSummary(store), [store]);
  const [filter, setFilter] = useState<'all' | 'collection' | 'overdue' | 'paid'>('all');
  const [partialFor, setPartialFor] = useState<PendingPayment | null>(null);
  const [partialAmt, setPartialAmt] = useState('');
  const [pendingDeleteRecord, setPendingDeleteRecord] = useState<PendingPayment | null>(null);
  const [partialMethod, setPartialMethod] = useState<PaymentMethod>(() => {
    const saved = localStorage.getItem('storeflow_last_payment_method');
    return saved === 'cash' || saved === 'pos' ? saved : 'transfer';
  });

  useEffect(() => {
    localStorage.setItem('storeflow_last_payment_method', partialMethod);
  }, [partialMethod]);

  const all = store.pendingPayments || [];
  const list = useMemo(() => {
    if (filter === 'paid') return all.filter(p => p.status === 'paid' || p.status === 'written_off');
    // Owed, and to be paid on collection, are two lists (src/lib/owed.ts).
    if (filter === 'collection') return summary.onCollection.list;
    if (filter === 'overdue') return summary.overdue;
    return summary.list;
  }, [all, filter, summary]);

  const heldIds = useMemo(() => new Set(summary.onCollection.list.map(p => p.id)), [summary]);

  // Learned per-customer repayment intelligence
  const repayInsights = useMemo(() => getRepaymentInsights(store), [store]);
  const insightByKey = useMemo(() => {
    const m = new Map<string, CustomerRepaymentInsight>();
    repayInsights.customers.forEach(c => m.set(c.customerKey, c));
    return m;
  }, [repayInsights]);
  const insightFor = (name: string) => insightByKey.get((name || '').trim().toLowerCase());
  const relDate = (iso?: string) => {
    if (!iso) return '—';
    const d = new Date(iso);
    const diff = Math.round((d.getTime() - Date.now()) / 86400000);
    if (diff === 0) return 'today';
    if (diff === 1) return 'tomorrow';
    if (diff > 0) return `in ${diff}d`;
    return `${Math.abs(diff)}d ago`;
  };

  const handleMarkPaid = (p: PendingPayment) => {
    setPartialFor(p);
    setPartialAmt(String(p.balance));
  };

  const handlePartial = () => {
    if (!partialFor) return;
    const amt = Number(partialAmt);
    if (!amt || amt <= 0) return showToast('Enter a valid amount', 'error');
    if (amt > partialFor.balance) return showToast('Amount exceeds the outstanding balance', 'error');
    let updated: StoreData;
    try { updated = addPaymentToPending(store, partialFor.id, amt, partialMethod, undefined, currentUser || { name: 'Owner', role: 'owner' }); }
    catch (error) { return showToast(error instanceof Error ? error.message : 'Payment failed', 'error'); }
    onUpdate(updated);
    showToast(`Recorded ₦${amt.toLocaleString()} from ${partialFor.customerName}`);
    setPartialFor(null); setPartialAmt('');
  };

  const handleDelete = (p: PendingPayment) => {
    setPendingDeleteRecord(p);
  };

  const confirmDeletePending = () => {
    if (!pendingDeleteRecord) return;
    onUpdate(deletePendingPayment(store, pendingDeleteRecord.id));
    showToast(`Written off outstanding balance for ${pendingDeleteRecord.customerName}`);
    setPendingDeleteRecord(null);
  };

  const call = (phone?: string) => phone ? window.open(`tel:${phone}`) : showToast('No phone number on file', 'error');
  const wa = (p: PendingPayment) => {
    if (!p.customerPhone) return showToast('No phone number on file', 'error');
    const msg = encodeURIComponent(`Hi ${p.customerName}{p.writtenOffAmount ? ' · Written off' : ''}, this is a friendly reminder about your outstanding balance of ₦${p.balance.toLocaleString()} at ${store.storeName}. Thank you!`);
    window.open(`https://wa.me/${p.customerPhone.replace(/\D/g, '')}?text=${msg}`, '_blank');
  };

  return (
    <div className="animate-fade-in space-y-4 pb-20">
      {/* Top summary — refreshed */}
      <div className="relative overflow-hidden rounded-2xl border border-warning/30 bg-gradient-to-br from-warning/20 via-warning/5 to-transparent p-4">
        <div className="absolute -top-8 -right-8 h-32 w-32 rounded-full bg-warning/10 blur-2xl pointer-events-none" />
        <div className="relative flex items-start justify-between gap-3">
          <div>
            <p className="text-[10px] uppercase tracking-[0.15em] text-muted-foreground font-display font-semibold">Total Owed</p>
            <p className="font-display text-[32px] leading-none font-bold text-warning mt-1">₦{summary.totalOwed.toLocaleString()}</p>
            <p className="text-[11px] text-muted-foreground mt-1.5">Across {summary.customerCount} customer{summary.customerCount === 1 ? '' : 's'}</p>
            {summary.onCollection.count > 0 && (
              <p className="text-[11px] text-muted-foreground mt-1">
                + ₦{Math.round(summary.onCollection.total).toLocaleString()} to pay on collection
              </p>
            )}
          </div>
          <div className="text-right">
            <div className="inline-flex flex-col items-end px-3 py-1.5 rounded-xl bg-success/15 border border-success/30">
              <span className="text-[9px] uppercase tracking-wider text-success/80 font-semibold">Recovery</span>
              <span className="font-display text-xl font-bold text-success leading-none">{summary.recoveryRate}%</span>
            </div>
          </div>
        </div>
        <div className="relative grid grid-cols-3 gap-1.5 mt-3">
          <div className="rounded-lg bg-background/50 backdrop-blur-sm border border-border/40 p-2">
            <p className="text-[9px] text-muted-foreground uppercase tracking-wider">Collected/mo</p>
            <p className="text-sm font-display font-bold text-success">₦{summary.collectedThisMonth.toLocaleString()}</p>
          </div>
          <div className="rounded-lg bg-background/50 backdrop-blur-sm border border-border/40 p-2">
            <p className="text-[9px] text-muted-foreground uppercase tracking-wider">Overdue</p>
            <p className="text-sm font-display font-bold text-destructive">{summary.overdue.length}</p>
          </div>
          <div className="rounded-lg bg-background/50 backdrop-blur-sm border border-border/40 p-2">
            <p className="text-[9px] text-muted-foreground uppercase tracking-wider">Avg debt</p>
            <p className="text-sm font-display font-bold text-foreground">₦{repayInsights.overallAvgDebtSize.toLocaleString()}</p>
          </div>
        </div>
      </div>

      {/* Flow's learned insight banner */}
      {repayInsights.customers.length > 0 && (
        <div className="rounded-2xl p-3 bg-gradient-to-r from-primary/10 to-transparent border border-primary/30 flex items-center gap-3">
          <div className="w-9 h-9 rounded-full bg-primary/20 flex items-center justify-center text-lg flex-shrink-0">🧠</div>
          <div className="min-w-0 flex-1">
            <p className="text-[10px] uppercase tracking-wider text-primary font-display font-bold">Flow has learned</p>
            <p className="text-xs text-foreground">
              {repayInsights.overallAvgDaysToClear !== null
                ? <>Customers typically clear debts in <b>{repayInsights.overallAvgDaysToClear} days</b>. Store reliability score: <b>{repayInsights.overallReliability}%</b>.</>
                : <>Watching {repayInsights.customers.length} customer{repayInsights.customers.length === 1 ? '' : 's'} · reliability score {repayInsights.overallReliability}%.</>
              }
            </p>
          </div>
        </div>
      )}

      {/* Filter chips */}
      <div className="flex gap-2">
        {((summary.onCollection.count > 0 ? ['all', 'collection', 'overdue', 'paid'] : ['all', 'overdue', 'paid']) as ('all' | 'collection' | 'overdue' | 'paid')[]).map(f => (
          <button key={f} onClick={() => setFilter(f)}
            className={`px-3 py-1.5 rounded-full text-xs font-display font-semibold border transition-colors ${
              filter === f ? 'bg-primary text-primary-foreground border-primary shadow-sm' : 'bg-card text-muted-foreground border-border hover:bg-surface-2'
            }`}>
            {f === 'all' ? 'Owed' : f === 'collection' ? 'On collection' : f === 'overdue' ? 'Overdue' : 'Paid'}
          </button>
        ))}
      </div>

      {/* List */}
      {list.length === 0 ? (
        <div className="bg-card border border-border rounded-xl p-8 text-center">
          <p className="text-3xl mb-2">{filter === 'paid' ? '📦' : '✨'}</p>
          <p className="text-sm text-muted-foreground">
            {filter === 'paid' ? 'No completed pending payments yet.' : 'No pending balances. Nice and clean.'}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {list.map(p => {
            const days = daysFromNow(p.dueDate);
            // Clothes still in the shop are not late in paying: they pay when they collect.
            const held = heldIds.has(p.id);
            // A pay-by day the owner wrote down wins over the ready-by day.
            const payDays = daysTo(p.payBy);
            const isOverdue = p.payBy ? payDays! < 0 : !held && days !== null && days < 0;
            const tone = p.status === 'paid' ? 'text-success' : isOverdue ? 'text-destructive' : 'text-warning';
            const ins = insightFor(p.customerName);
            const rel = ins?.reliabilityScore ?? null;
            const relChipClass = rel === null
              ? 'bg-muted text-muted-foreground border-border'
              : rel >= 75 ? 'bg-success/15 text-success border-success/30'
              : rel >= 45 ? 'bg-warning/15 text-warning border-warning/30'
              : 'bg-destructive/15 text-destructive border-destructive/30';
            return (
              <div key={p.id} className="p-3 rounded-xl bg-card border border-border space-y-2 hover:border-border/80 transition-colors">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <p className="font-display font-bold text-sm truncate">{p.customerName}{p.writtenOffAmount ? ' · Written off' : ''}</p>
                      {rel !== null && ins!.sampleSize >= 2 && (
                        <span className={`text-[9px] px-1.5 py-0.5 rounded-full border font-display font-bold ${relChipClass}`}>
                          {rel}% reliable
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate">{p.items.map(i => `${i.quantity}× ${i.productName}`).join(', ')}</p>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <p className={`font-display font-bold ${tone}`}>₦{p.balance.toLocaleString()}</p>
                    {p.payBy ? (
                      <p className={`text-[10px] ${isOverdue ? 'text-destructive' : payDays === 0 ? 'text-warning font-bold' : 'text-muted-foreground'}`}>
                        {isOverdue ? `Overdue ${Math.abs(payDays!)}d` : payDays === 0 ? 'Pay today' : `Pay by ${SHORT_DAY(p.payBy)}`}
                      </p>
                    ) : p.dueDate && (
                      <p className={`text-[10px] ${isOverdue ? 'text-destructive' : 'text-muted-foreground'}`}>
                        {held ? 'To pay on collection' : isOverdue ? `Overdue ${Math.abs(days!)}d` : days === 0 ? 'Due today' : `${days}d left`}
                      </p>
                    )}
                  </div>
                </div>

                {/* Progress + numbers */}
                <div>
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground mb-1">
                    <span>₦{p.paid.toLocaleString()} <span className="opacity-60">of</span> ₦{p.total.toLocaleString()}</span>
                    <span className="font-display font-semibold">{Math.round((p.paid / p.total) * 100)}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-surface-2 overflow-hidden">
                    <div className="h-full bg-gradient-to-r from-success/80 to-success transition-all" style={{ width: `${Math.min(100, (p.paid / p.total) * 100)}%` }} />
                  </div>
                </div>

                {/* The day it should be paid: written once, reminded on the day. */}
                {p.status === 'pending' && (
                  <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-surface-2 border border-border" data-pay-by>
                    <span className="text-[11px] text-muted-foreground">Pay by</span>
                    <input
                      type="date"
                      value={toDateBox(p.payBy)}
                      min={toDateBox(new Date().toISOString())}
                      onChange={event => {
                        const next = setPendingPayBy(store, p.id, fromDateBox(event.target.value));
                        onUpdate(next);
                        if (event.target.value) showToast(`${p.customerName} should pay by ${SHORT_DAY(fromDateBox(event.target.value)!)}`);
                      }}
                      className="bg-transparent text-xs font-display font-bold text-right focus:outline-none"
                      aria-label={`Pay by date for ${p.customerName}`}
                    />
                  </label>
                )}

                {/* Per-customer predictive insight strip */}
                {p.status === 'pending' && ins && ins.sampleSize >= 2 && (
                  <div className="grid grid-cols-3 gap-1.5 p-2 rounded-lg bg-primary/5 border border-primary/20 text-center">
                    <div>
                      <p className="text-[8px] uppercase text-muted-foreground tracking-wider">Usually pays</p>
                      <p className="text-[11px] font-display font-bold text-primary">
                        {ins.avgDaysBetweenPayments !== null ? `every ${ins.avgDaysBetweenPayments}d` : '—'}
                      </p>
                    </div>
                    <div className="border-x border-primary/20">
                      <p className="text-[8px] uppercase text-muted-foreground tracking-wider">Avg debt</p>
                      <p className="text-[11px] font-display font-bold text-foreground">₦{ins.avgDebtSize.toLocaleString()}</p>
                    </div>
                    <div>
                      <p className="text-[8px] uppercase text-muted-foreground tracking-wider">Next pay</p>
                      <p className="text-[11px] font-display font-bold text-warning">{ins.paymentOverdue ? 'Expected payment overdue' : relDate(ins.predictedNextPaymentDate)}</p>
                    </div>
                  </div>
                )}
                {p.status === 'pending' && (
                  <div className="grid grid-cols-5 gap-1.5 pt-1">
                    <button onClick={() => call(p.customerPhone)} className="p-2 rounded-lg bg-surface-2 text-[10px] font-display font-semibold">📞 Call</button>
                    <button onClick={() => wa(p)} className="p-2 rounded-lg bg-success/15 text-success text-[10px] font-display font-semibold">💬 WhatsApp</button>
                    <button onClick={() => { setPartialFor(p); setPartialAmt(''); setPartialMethod(localStorage.getItem('storeflow_last_payment_method') === 'cash' ? 'cash' : localStorage.getItem('storeflow_last_payment_method') === 'pos' ? 'pos' : 'transfer'); }} className="p-2 rounded-lg bg-primary/15 text-primary text-[10px] font-display font-semibold">+ Partial</button>
                    <button onClick={() => handleMarkPaid(p)} className="p-2 rounded-lg bg-success text-white text-[10px] font-display font-semibold">✓ Paid</button>
                    <button aria-label="Write off remaining debt" onClick={() => handleDelete(p)} className="p-2 rounded-lg bg-destructive/15 text-destructive text-[10px] font-display font-semibold">🗑</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Partial payment modal */}
      {partialFor && (
        <div className="fixed inset-0 z-50 bg-background/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-4" onClick={() => setPartialFor(null)}><ScrollLock />
          <div className="w-full max-w-sm bg-card border border-border rounded-2xl p-4 space-y-3" onClick={e => e.stopPropagation()}>
            <div>
              <p className="text-xs text-muted-foreground">Record payment from</p>
              <p className="font-display font-bold">{partialFor.customerName}</p>
              <p className="text-xs text-muted-foreground">Balance: <span className="text-warning font-semibold">₦{partialFor.balance.toLocaleString()}</span></p>
            </div>
            <input autoFocus type="number" placeholder="Amount paid" value={partialAmt}
              onChange={e => setPartialAmt(e.target.value)}
              className="w-full p-3 rounded-lg bg-surface-2 border border-border text-center text-lg font-display" />
            <div className="grid grid-cols-3 gap-1.5">
              {(['transfer', 'pos', 'cash'] as PaymentMethod[]).map(m => (
                <button key={m} onClick={() => setPartialMethod(m)}
                  className={`p-2 rounded-lg text-xs font-display font-semibold border ${
                    partialMethod === m ? 'bg-primary/15 text-primary border-primary/50' : 'bg-surface-2 text-muted-foreground border-border'
                  }`}>{m === 'pos' ? 'CARD' : m.toUpperCase()}</button>
              ))}
            </div>
            <div className="flex gap-2">
              <button onClick={() => setPartialFor(null)} className="flex-1 p-2.5 rounded-lg bg-surface-2 text-sm">Cancel</button>
              <button onClick={handlePartial} className="flex-1 p-2.5 rounded-lg bg-success text-white text-sm font-bold">Record</button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={Boolean(pendingDeleteRecord)}
        title="Write off outstanding debt?"
        description={pendingDeleteRecord ? `Forgive the remaining ₦${pendingDeleteRecord.balance.toLocaleString()} owed by ${pendingDeleteRecord.customerName}? Payments and sale history will be kept.` : ''}
        confirmText="Write off debt"
        cancelText="Cancel"
        variant="danger"
        icon="💳"
        onConfirm={confirmDeletePending}
        onCancel={() => setPendingDeleteRecord(null)}
      />
    </div>
  );
}
