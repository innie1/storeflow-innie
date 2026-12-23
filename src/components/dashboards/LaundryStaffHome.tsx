import { Plus, Search, Wallet } from 'lucide-react';
import type { StoreData, TabId } from '@/types/store';
import { useLaundryDayBoard, useLaundryRecords, openLaundryList } from '@/components/laundry/LaundryDayBoard';
import { requestLaundryWorkspace } from '@/lib/laundry-workspace';
import { canOpenTab, canSeeMoney } from '@/lib/permissions';
import { isBusinessTabAllowed } from '@/lib/business-runtime';
import { LAUNDRY_WORKFLOW_STAGES } from '@/lib/laundry-offline';
import { requestExpenseForm } from '@/lib/expense-shortcut';

interface Props {
  store: StoreData;
  orders?: any[];
  onNavigate: (tab: any) => void;
  currentUser?: any;
}

/**
 * One home for every worker in a laundry, whatever their role.
 *
 * Each role had its own screen, written for a shop that sells stock: a manager
 * at a laundry opened on "Active inventory" and "₦NaN". This is the day's
 * work instead, and each part shows only to somebody whose role can open
 * what it leads to. The owner keeps their own dashboard.
 */
export default function LaundryStaffHome({ store, orders = [], onNavigate, currentUser }: Props) {
  const may = (tab: TabId) => canOpenTab(tab, currentUser) && isBusinessTabAllowed(store, tab);
  const seesJobs = may('laundry-records' as TabId);
  const board = useLaundryDayBoard(store, orders, seesJobs);
  const records = useLaundryRecords(store, orders, seesJobs);

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const paidToday = (store.sales || []).filter(s => new Date(s.date).getTime() >= today.getTime());
  const takenToday = paidToday.reduce((sum, s) => sum + (Number(s.total) || 0), 0);

  const toWash = Math.max(0, board.waitingCount - board.ready);
  const latest = [...records].sort((a, b) => b.createdAt - a.createdAt).slice(0, 5);
  const stageLabel = (stage: string) => LAUNDRY_WORKFLOW_STAGES.find(s => s.id === stage)?.label || 'Received';

  return (
    <div className="space-y-3 animate-fade-in pb-4 text-left">
      {canSeeMoney(currentUser) && (
        <section aria-label="Money taken today" className="rounded-2xl border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">Money taken today</p>
          <p className="font-display font-bold text-2xl text-primary mt-1">₦{takenToday.toLocaleString()}</p>
          <p className="text-xs text-muted-foreground mt-1">
            {paidToday.length} {paidToday.length === 1 ? 'job' : 'jobs'} paid{board.owed > 0 ? ` · ₦${board.owed.toLocaleString()} still owed` : ''}
          </p>
        </section>
      )}

      {seesJobs && (
        <section className="grid grid-cols-2 gap-2">
          {[
            { key: 'wash', label: 'To wash', mark: '🫧', value: toWash, filter: 'active', tone: 'text-sky-300', edge: 'border-sky-500/40' },
            { key: 'ready', label: 'Ready for pickup', mark: '✅', value: board.ready, filter: 'ready', tone: 'text-success', edge: 'border-emerald-500/40' },
          ].map(tile => (
            <button key={tile.key} type="button" onClick={() => openLaundryList(onNavigate, tile.filter)}
              className={`rounded-2xl border-2 ${tile.edge} bg-card p-4 text-left active:bg-surface-2`}>
              <span className="block text-xs text-muted-foreground"><span aria-hidden="true">{tile.mark} </span>{tile.label}</span>
              <span className={`block font-display font-bold text-2xl mt-1 ${tile.value > 0 ? tile.tone : 'text-muted-foreground'}`}>{tile.value}</span>
            </button>
          ))}
        </section>
      )}

      {(seesJobs || may('customers' as TabId) || may('expenses' as TabId)) && (
        <section className="grid grid-cols-2 gap-2">
          {seesJobs && (
            <button type="button" onClick={() => { requestLaundryWorkspace('record'); onNavigate('laundry-records'); }}
              className="h-12 rounded-2xl bg-primary text-primary-foreground font-display font-bold flex items-center justify-center gap-1.5">
              <Plus className="w-4 h-4" /> New job
            </button>
          )}
          {may('customers' as TabId) && (
            <button type="button" onClick={() => onNavigate('customers')}
              className="h-12 rounded-2xl border-2 border-sky-500/50 bg-card text-sky-200 font-display font-bold flex items-center justify-center gap-1.5">
              <Search className="w-4 h-4" /> Find customer
            </button>
          )}
          {may('expenses' as TabId) && (
            <button type="button" onClick={() => { requestExpenseForm(); onNavigate('expenses'); }}
              className="h-12 rounded-2xl border-2 border-rose-400/50 bg-card text-rose-200 font-display font-bold flex items-center justify-center gap-1.5 last:odd:col-span-2">
              <Wallet className="w-4 h-4" /> Record expense
            </button>
          )}
        </section>
      )}

      {seesJobs && (
        <section aria-label="Latest jobs" className="rounded-2xl border border-border bg-card divide-y divide-border">
          <h3 className="px-4 py-3 font-display font-bold text-sm">Latest jobs</h3>
          {latest.length === 0 ? (
            <p className="px-4 py-3 text-xs text-muted-foreground">No jobs yet. Tap New job to take one in.</p>
          ) : latest.map(job => (
            <div key={job.key} className="px-4 py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-sm truncate">{job.customerName}</p>
                <p className="text-xs text-muted-foreground truncate">{job.garmentSummary || job.serviceName}</p>
              </div>
              <span className={`shrink-0 text-[11px] font-bold px-2 py-0.5 rounded-full ${job.stage === 'ready' ? 'bg-success/15 text-success' : job.stage === 'received' ? 'bg-surface-2 text-muted-foreground' : 'bg-primary/10 text-primary'}`}>
                {stageLabel(job.stage)}
              </span>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
