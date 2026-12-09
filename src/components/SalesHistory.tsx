import { useState, useMemo } from 'react';
import { canDelete, canSeeMoney, type ActingUser } from '@/lib/permissions';
import { byContributor, recordedByLabel } from '@/lib/recorded-by';
import RecordedByFilter from '@/components/RecordedByFilter';
import { format, startOfDay, startOfMonth, subDays } from 'date-fns';
import { rangeWindow } from '@/lib/revenue-window';
import { StoreData, Sale, Expense, Restock, type UndoReason, type UndonePayment } from '@/types/store';
import UndoPaymentSheet from '@/components/UndoPaymentSheet';
import { clearSales, deleteSale, deleteExpense, getTrash, saveStoreDurably } from '@/lib/store-data';
import { exportHistoryCSV, exportHistoryPDF } from '@/lib/export-data';
import { showToast } from '@/components/Toast';
import SaleReceipt from '@/components/SaleReceipt';
import ConfirmAccessCode from '@/components/ConfirmAccessCode';
import RecentlyDeleted from '@/components/RecentlyDeleted';
import { Search, Trash2, FileText, FileSpreadsheet, Wallet, Package, Receipt, ListFilter, X, ChevronDown, Undo2 } from 'lucide-react';
import ScrollLock from '@/components/ScrollLock';
import { isServiceFirstBusiness } from '@/lib/business-runtime';
import HistoryEntrySheet, { type HistorySheetItem } from '@/components/HistoryEntrySheet';
import { findBundleBits, laundryRefOf, laundrySaleDetail, saleCode, splitLaundryName } from '@/lib/laundry-sale';
import { reverseLaundryPayment } from '@/lib/laundry-money';
import { shopLaundryRecords } from '@/lib/shop-laundry';

interface SalesHistoryProps {
  store: StoreData;
  onUpdate: (store: StoreData) => void;
  /**
   * Who is looking.
   *
   * This screen took no user at all, so it showed its takings and its delete
   * controls to whoever opened it — and "Reports" in the More sheet led an
   * attendant straight here.
   */
  currentUser?: ActingUser | null;
}

type HistoryFilter = 'all' | 'sales' | 'restocks' | 'expenses';
type DateRange = 'today' | 'yesterday' | '7days' | 'month' | 'all';

function isLaundryReceipt(entry: HistoryEntry): boolean {
  return !entry.undone && entry.type === 'sale' && !Array.isArray(entry.raw) && !!laundryRefOf(entry.raw as Sale);
}

interface HistoryEntry {
  id: string;
  type: 'sale' | 'restock' | 'expense';
  date: string;
  title: string;
  subtitle: string;
  amount: number;
  amountColor: string;
  icon: React.ReactNode;
  raw: Sale | Sale[] | Restock | Expense;
  /** Carried up from the record so the list can label and filter by it. */
  recordedByName?: string;
  recordedByRole?: string;
  /** The code the line is known by: a laundry bundle's own code, or the receipt's. */
  code?: string;
  /** Words the search box also matches: the bundle code and the customer. */
  searchText?: string;
  /** A matching restock row already represents this expense in the totals. */
  mirroredRestock?: boolean;
  /** A laundry payment that was undone: shown crossed out, never counted. */
  undone?: UndonePayment;
}

/**
 * Money in, money spent, and what is left, over one stretch of days.
 *
 * The figures under the total used to be in-minus-out with nothing to say so:
 * "This month +₦34,300" read as the month's takings when it was the takings
 * less everything spent. Each is now said in full.
 */
interface MoneyTotals { cameIn: number; spent: number; left: number }

function moneyTotals(entries: { amount: number }[]): MoneyTotals {
  const cameIn = entries.filter(e => e.amount > 0).reduce((s, e) => s + e.amount, 0);
  const spent = entries.filter(e => e.amount < 0).reduce((s, e) => s - e.amount, 0);
  return { cameIn, spent, left: cameIn - spent };
}

const naira = (value: number) => `₦${Math.round(Math.abs(value)).toLocaleString()}`;
const signed = (value: number) => `${value < 0 ? '−' : ''}${naira(value)}`;

const DATE_RANGE_LABELS: Record<DateRange, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  '7days': 'Last 7 Days',
  month: 'This Month',
  all: 'All Time',
};
const DATE_RANGE_OPTIONS: DateRange[] = ['today', 'yesterday', '7days', 'month', 'all'];

function dateRangeWindow(range: DateRange): { start: number | null; end: number | null } {
  const now = new Date();
  switch (range) {
    case 'today': return { start: startOfDay(now).getTime(), end: null };
    case 'yesterday': return { start: startOfDay(subDays(now, 1)).getTime(), end: startOfDay(now).getTime() };
    case '7days': return { start: startOfDay(subDays(now, 6)).getTime(), end: null };
    case 'month': return { start: startOfMonth(now).getTime(), end: null };
    case 'all': return { start: null, end: null };
  }
}

export default function SalesHistory({ store, onUpdate, currentUser }: SalesHistoryProps) {
  const mayDelete = canDelete(currentUser);
  /** Whose work to show. null is everyone; the list is never hidden by role. */
  const [recordedBy, setRecordedBy] = useState<string | null>(null);
  const maySeeMoney = canSeeMoney(currentUser);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [dateRange, setDateRange] = useState<DateRange>('all');
  const [dateMenuOpen, setDateMenuOpen] = useState(false);
  const [viewReceipt, setViewReceipt] = useState<Sale | Sale[] | null>(null);
  const [viewEntry, setViewEntry] = useState<HistorySheetItem | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDelId, setConfirmDelId] = useState<HistoryEntry | null>(null);
  const [reversing, setReversing] = useState(false);
  const reversal = !!confirmDelId && isLaundryReceipt(confirmDelId);
  const [showTrash, setShowTrash] = useState(false);
  const [viewBatch, setViewBatch] = useState<Restock[] | null>(null);

  const restockStats = useMemo(() => {
    if (!viewBatch) return {};
    const stats: Record<string, { day: number; dayCost: number; week: number; weekCost: number; month: number; monthCost: number }> = {};
    
    viewBatch.forEach(item => {
      const pId = item.productId;
      const rDate = new Date(item.date);
      
      const dayStart = new Date(rDate); dayStart.setHours(0, 0, 0, 0);
      const dayEnd = new Date(rDate); dayEnd.setHours(23, 59, 59, 999);
      
      const dayOfWeek = rDate.getDay();
      const weekStart = new Date(rDate); weekStart.setDate(rDate.getDate() - dayOfWeek); weekStart.setHours(0, 0, 0, 0);
      const weekEnd = new Date(weekStart); weekEnd.setDate(weekStart.getDate() + 6); weekEnd.setHours(23, 59, 59, 999);
      
      const monthStart = new Date(rDate.getFullYear(), rDate.getMonth(), 1, 0, 0, 0, 0);
      const monthEnd = new Date(rDate.getFullYear(), rDate.getMonth() + 1, 0, 23, 59, 59, 999);
      
      const allRestocks = (store.restocks || []).filter(x => x.productId === pId);
      
      let daySum = 0; let dayCost = 0;
      let weekSum = 0; let weekCost = 0;
      let monthSum = 0; let monthCost = 0;
      
      allRestocks.forEach(x => {
        const xDate = new Date(x.date);
        const qty = x.quantity;
        const cost = x.total;
        
        if (xDate >= dayStart && xDate <= dayEnd) {
          daySum += qty;
          dayCost += cost;
        }
        if (xDate >= weekStart && xDate <= weekEnd) {
          weekSum += qty;
          weekCost += cost;
        }
        if (xDate >= monthStart && xDate <= monthEnd) {
          monthSum += qty;
          monthCost += cost;
        }
      });
      
      stats[pId] = {
        day: daySum,
        dayCost,
        week: weekSum,
        weekCost,
        month: monthSum,
        monthCost
      };
    });
    
    return stats;
  }, [viewBatch, store.restocks]);

  const trashCount = getTrash(store).length;

  // Every record, whatever the chips below say: the money figures are the
  // shop's, and a chip that only narrows the list must not change them.
  const allEntries = useMemo<HistoryEntry[]>(() => {
    const items: HistoryEntry[] = [];
    const restocks = store.restocks || [];
    const restockBatches = new Set(restocks.map(restock => restock.batchId).filter(Boolean));
    const laundryCustomer = (ref: string) => (store.pendingPayments || []).find(p => p.id === `laundry-${ref}`)?.customerName || '';

    {
      const groupedSales = new Map<string, Sale[]>();
      const singleSales: Sale[] = [];
      store.sales.forEach(s => {
        if (s.transactionId) {
          const arr = groupedSales.get(s.transactionId) || [];
          arr.push(s);
          groupedSales.set(s.transactionId, arr);
        } else {
          singleSales.push(s);
        }
      });

      groupedSales.forEach((group, txId) => {
        const total = group.reduce((sum, s) => sum + s.total, 0);
        const totalQty = group.reduce((sum, s) => sum + s.quantity, 0);
        const firstSale = group[0];
        const isOnlineOrder = firstSale.channel === 'online_order';
        items.push({
          id: txId,
          type: 'sale',
          date: firstSale.date,
          title: group.length === 1
            ? firstSale.productName
            : `${isOnlineOrder ? 'Online Order' : 'Sale'} — ${group.length} items`,
          subtitle: group.length === 1 
            ? `${firstSale.quantity} × ₦${firstSale.unitPrice.toLocaleString()}` 
            : `${totalQty} items${isOnlineOrder ? ' · Online Order' : ''}`,
          amount: total,
          amountColor: 'text-primary',
          icon: isOnlineOrder ? <Package className="w-4 h-4" /> : <Wallet className="w-4 h-4" />,
          raw: group,
          code: saleCode(firstSale),
          recordedByName: firstSale.recordedByName,
          recordedByRole: firstSale.recordedByRole,
        });
      });

      singleSales.forEach(s => {
        const ref = laundryRefOf(s);
        if (ref) {
          // A payment on a bundle: the service, who paid, and the bundle's own code.
          const { serviceName } = splitLaundryName(s.productName);
          const customer = laundryCustomer(ref);
          items.push({
            id: s.id,
            type: 'sale',
            date: s.date,
            title: serviceName,
            subtitle: customer ? `Payment · ${customer}` : 'Payment',
            amount: s.total,
            amountColor: 'text-primary',
            icon: <Wallet className="w-4 h-4" />,
            raw: s,
            recordedByName: s.recordedByName,
            recordedByRole: s.recordedByRole,
            code: saleCode(s),
            searchText: `${saleCode(s)} ${customer} ${s.productName}`,
          });
          return;
        }
        items.push({
          id: s.id,
          type: 'sale',
          date: s.date,
          title: s.productName,
          code: saleCode(s),
          subtitle: `${s.quantity} × ₦${s.unitPrice.toLocaleString()}`,
          amount: s.total,
          amountColor: 'text-primary',
          icon: <Wallet className="w-4 h-4" />,
          raw: s,
          recordedByName: s.recordedByName,
          recordedByRole: s.recordedByRole,
        });
      });

      // Undone laundry payments stay in the list, crossed out, so nobody
      // wonders where the money went. They count for nothing.
      for (const owed of store.pendingPayments || []) {
        if (!owed.id.startsWith('laundry-')) continue;
        (owed.undonePayments || []).forEach((undone, index) => {
          const fake = { id: undone.saleId || `${owed.id}-undone-${index}`, productName: undone.productName || owed.items?.[0]?.productName || 'Laundry', pendingPaymentId: owed.id } as Sale;
          const { serviceName } = splitLaundryName(fake.productName);
          items.push({
            id: `undone-${owed.id}-${index}`,
            type: 'sale',
            date: undone.date,
            title: serviceName,
            subtitle: `Undone by ${undone.undoneBy} · ${undone.reason}`,
            amount: undone.amount,
            amountColor: 'text-muted-foreground',
            icon: <Undo2 className="w-4 h-4" />,
            raw: fake,
            recordedByName: undone.takenBy,
            code: saleCode(fake),
            searchText: `${saleCode(fake)} ${owed.customerName} ${fake.productName} undone`,
            undone,
          });
        });
      }
    }

    {
      const grouped = new Map<string, Restock[]>();
      const singles: Restock[] = [];
      restocks.forEach(r => {
        if (r.batchId) {
          const arr = grouped.get(r.batchId) || [];
          arr.push(r);
          grouped.set(r.batchId, arr);
        } else {
          singles.push(r);
        }
      });
      grouped.forEach((batch, batchId) => {
        const total = batch.reduce((s, r) => s + r.total, 0);
        const totalQty = batch.reduce((s, r) => s + r.quantity, 0);
        const funding = batch[0].funding;
        const fundingLabel = funding === 'new_money' ? 'new money' : funding === 'balance' ? 'from balance' : '';
        items.push({
          id: batchId,
          type: 'restock',
          date: batch[0].date,
          title: batch.length === 1 ? batch[0].productName : `Restock — ${batch.length} items`,
          subtitle: `${totalQty} units${fundingLabel ? ' • ' + fundingLabel : ''}`,
          amount: -total,
          amountColor: 'text-warning',
          icon: <Package className="w-4 h-4" />,
          raw: batch[0],
          recordedByName: batch[0].recordedByName,
          recordedByRole: batch[0].recordedByRole,
        });
      });
      singles.forEach(r => {
        items.push({
          id: r.id,
          type: 'restock',
          date: r.date,
          title: r.productName,
          subtitle: `Restocked ${r.quantity} units @ ₦${r.costPrice.toLocaleString()}`,
          amount: -r.total,
          amountColor: 'text-warning',
          icon: <Package className="w-4 h-4" />,
          raw: r,
          recordedByName: r.recordedByName,
          recordedByRole: r.recordedByRole,
        });
      });
    }

    {
      (store.expenses || []).forEach(e => {
        items.push({
          id: e.id,
          type: 'expense',
          date: e.date,
          title: e.category,
          subtitle: e.note || 'Manual expense',
          amount: -e.amount,
          amountColor: 'text-destructive',
          icon: <Receipt className="w-4 h-4" />,
          raw: e,
          // Expenses keep who entered them as an object; the list reads names.
          mirroredRestock: e.source === 'restock' && restockBatches.has(e.restockBatchId),
          recordedByName: e.recordedBy?.name,
          recordedByRole: e.recordedBy?.role,
        });
      });
    }

    items.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    return items;
  }, [store]);

  const entries = useMemo(() => {
    if (filter === 'all') return allEntries.filter(e => !e.mirroredRestock);
    const type = filter === 'sales' ? 'sale' : filter === 'restocks' ? 'restock' : 'expense';
    return allEntries.filter(e => e.type === type);
  }, [allEntries, filter]);

  const inDateRange = (dateStr: string) => {
    const { start, end } = dateRangeWindow(dateRange);
    const t = new Date(dateStr).getTime();
    return (start === null || t >= start) && (end === null || t < end);
  };

  const periodEntries = useMemo(() => entries.filter(e => inDateRange(e.date)), [entries, dateRange]);

  // Money summaries follow the person and date, across all record types.
  const moneyEntries = useMemo(
    () => byContributor(allEntries.filter(e => !e.mirroredRestock && !e.undone), recordedBy),
    [allEntries, recordedBy],
  );
  const periodSummary = useMemo(
    () => moneyTotals(moneyEntries.filter(e => inDateRange(e.date))),
    [moneyEntries, dateRange],
  );

  const referenceStats = useMemo(() => {
    const now = new Date();
    const week = rangeWindow('week', now.getTime());
    const inRange = (start: number, end: number | null) => moneyTotals(moneyEntries.filter(e => {
      const t = new Date(e.date).getTime();
      return t >= start && (end === null || t < end);
    }));
    return [
      { label: 'Today', totals: inRange(startOfDay(now).getTime(), null) },
      { label: 'Yesterday', totals: inRange(startOfDay(subDays(now, 1)).getTime(), startOfDay(now).getTime()) },
      { label: 'This week', totals: inRange(week.from, week.to) },
      { label: 'This month', totals: inRange(startOfMonth(now).getTime(), null) },
    ];
  }, [moneyEntries]);

  // Person, then date, then text. Choosing a person narrows what is listed,
  // never who may see it: the whole point is telling the work apart.
  const peopleEntries = byContributor(periodEntries, recordedBy);
  const filtered = search
    ? peopleEntries.filter(e =>
        e.title.toLowerCase().includes(search.toLowerCase()) ||
        e.subtitle.toLowerCase().includes(search.toLowerCase()) ||
        (e.searchText || '').toLowerCase().includes(search.toLowerCase()) ||
        e.id.toLowerCase().includes(search.toLowerCase())
      )
    : peopleEntries;

  /** What a sale line opens: its bundle when it was a laundry payment, its basket otherwise. */
  const sheetItemFor = (entry: HistoryEntry): HistorySheetItem => {
    const sales = Array.isArray(entry.raw) ? entry.raw as Sale[] : [entry.raw as Sale];
    const ref = sales.length === 1 ? laundryRefOf(sales[0]) : null;
    if (ref) {
      const bundle = findBundleBits(shopLaundryRecords(String(store.accessCode || '')), ref, saleCode(sales[0]));
      const detail = laundrySaleDetail(store, sales[0], bundle);
      if (detail) return { kind: 'laundry', sale: sales[0], detail };
    }
    return { kind: 'sale', sales };
  };

  const handleClear = () => {
    if (store.sales.length === 0) return;
    setConfirmClear(true);
  };

  const doClear = () => {
    onUpdate(clearSales(store));
    setConfirmClear(false);
    showToast('Sales history cleared (recoverable for 7 days)');
  };

  const doUndoPayment = async (reason: UndoReason) => {
    if (!confirmDelId || reversing) return;
    {
      const next = reverseLaundryPayment(store, confirmDelId.id, currentUser as { name?: string; role?: string } | undefined, reason);
      if (next === store) {
        showToast('This payment could not be matched to its ticket. No money was changed.', 'error');
        return;
      }
      setReversing(true);
      try {
        await saveStoreDurably(next);
        onUpdate(next);
        setConfirmDelId(null);
        showToast('Payment undone. The other payments were kept.');
      } catch {
        showToast('The undo could not be saved. Try again.', 'error');
      } finally {
        setReversing(false);
      }
    }
  };

  const doDeleteEntry = () => {
    if (!confirmDelId) return;
    if (confirmDelId.type === 'sale') {
      onUpdate(deleteSale(store, confirmDelId.id));
    } else if (confirmDelId.type === 'expense') {
      onUpdate(deleteExpense(store, confirmDelId.id));
    }
    setConfirmDelId(null);
    showToast('Item deleted (recoverable for 7 days)');
  };

  const filters: { key: HistoryFilter; label: string; icon: React.ReactNode }[] = [
    { key: 'all', label: 'All', icon: <ListFilter className="w-3.5 h-3.5" /> },
    { key: 'sales', label: isServiceFirstBusiness(store) ? 'Payments' : 'Sales', icon: <Wallet className="w-3.5 h-3.5" /> },
    // A shop that keeps no stock has nothing to restock.
    ...(isServiceFirstBusiness(store) ? [] : [{ key: 'restocks' as HistoryFilter, label: 'Restocks', icon: <Package className="w-3.5 h-3.5" /> }]),
    { key: 'expenses', label: 'Expenses', icon: <Receipt className="w-3.5 h-3.5" /> },
  ];

  const channelSplit = useMemo(() => {
    let onlineRevenue = 0;
    let inStoreRevenue = 0;
    let unlabeled = 0;
    store.sales.forEach(s => {
      if (s.channel === 'online_order') onlineRevenue += s.total;
      else if (s.channel === 'in_store') inStoreRevenue += s.total;
      else unlabeled += s.total;
    });
    const total = onlineRevenue + inStoreRevenue + unlabeled;
    return {
      onlineRevenue, inStoreRevenue, unlabeled, total,
      onlinePct: total > 0 ? Math.round((onlineRevenue / total) * 100) : 0,
      inStorePct: total > 0 ? Math.round((inStoreRevenue / total) * 100) : 0,
    };
  }, [store.sales]);

  return (
    <div className="animate-fade-in space-y-2">
      {/* Only worth showing once some money has come in online: a shop that
          sells only at the counter learns nothing from "Online 0%". */}
      {channelSplit.onlineRevenue > 0 && (
        <div className="p-3.5 rounded-xl bg-card border border-border">
          <p className="text-[10px] text-muted-foreground uppercase font-bold mb-2">Where Your Sales Come From</p>
          <div className="w-full h-2 rounded-full bg-surface-3 overflow-hidden flex">
            <div className="h-full bg-primary" style={{ width: `${channelSplit.inStorePct}%` }} />
            <div className="h-full bg-success" style={{ width: `${channelSplit.onlinePct}%` }} />
          </div>
          <div className="flex justify-between mt-1.5 text-[11px]">
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-primary inline-block" /> In-Store {channelSplit.inStorePct}% (₦{channelSplit.inStoreRevenue.toLocaleString()})</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-success inline-block" /> Online {channelSplit.onlinePct}% (₦{channelSplit.onlineRevenue.toLocaleString()})</span>
          </div>
        </div>
      )}

      {/* Time frame + summary. The totals are the shop's takings, so they
          are management only; the date filter itself stays for everyone. */}
      <div className="p-2.5 rounded-xl bg-card border border-border space-y-2">
        <div className="flex items-end justify-between gap-2">
          <div className="relative">
            <span
              role="button"
              tabIndex={0}
              onClick={() => setDateMenuOpen(v => !v)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') setDateMenuOpen(v => !v); }}
              className="inline-flex items-center gap-1 text-[10px] text-muted-foreground uppercase tracking-wide font-display font-bold hover:text-foreground active:scale-95 transition cursor-pointer"
            >
              {DATE_RANGE_LABELS[dateRange]} <ChevronDown className={`w-3 h-3 transition-transform ${dateMenuOpen ? 'rotate-180' : ''}`} />
            </span>
            {dateMenuOpen && (
              <><ScrollLock />
                <span role="presentation" className="fixed inset-0 z-10" onClick={() => setDateMenuOpen(false)} />
                <div className="absolute left-0 top-full mt-1 z-20 bg-card border border-border rounded-xl shadow-lg py-1 min-w-[150px]">
                  {DATE_RANGE_OPTIONS.map(r => (
                    <span
                      key={r}
                      role="button"
                      tabIndex={0}
                      onClick={() => { setDateRange(r); setDateMenuOpen(false); }}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { setDateRange(r); setDateMenuOpen(false); } }}
                      className={`block w-full text-left px-3 py-2 text-xs font-display font-semibold cursor-pointer ${r === dateRange ? 'text-primary bg-primary/10' : 'text-foreground hover:bg-surface-2'}`}
                    >
                      {DATE_RANGE_LABELS[r]}
                    </span>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {maySeeMoney && (
        <div className="grid grid-cols-3 gap-1.5 text-center">
          <div className="px-2 py-1.5 rounded-lg bg-success/10 border border-success/20 min-w-0">
            <p className="text-[10px] text-muted-foreground">Came in</p>
            <p className="font-display font-bold text-sm text-success truncate">{naira(periodSummary.cameIn)}</p>
          </div>
          <div className="px-2 py-1.5 rounded-lg bg-destructive/10 border border-destructive/20 min-w-0">
            <p className="text-[10px] text-muted-foreground">Spent</p>
            <p className="font-display font-bold text-sm text-destructive truncate">{naira(periodSummary.spent)}</p>
          </div>
          <div className="px-2 py-1.5 rounded-lg bg-surface-2 border border-border min-w-0">
            <p className="text-[10px] text-muted-foreground">Money left after recorded spending</p>
            <p className={`font-display font-bold text-sm truncate ${periodSummary.left < 0 ? 'text-destructive' : 'text-foreground'}`}>{signed(periodSummary.left)}</p>
          </div>
        </div>
        )}

        {maySeeMoney && (
        <table className="w-full text-[11px] border-t border-border/60" data-money-table>
          <thead>
            <tr className="text-muted-foreground">
              <th className="text-left font-normal pt-1.5"><span className="sr-only">When</span></th>
              <th className="text-right font-normal pt-1.5">Came in</th>
              <th className="text-right font-normal pt-1.5">Spent</th>
              <th className="text-right font-normal pt-1.5">Left after spending</th>
            </tr>
          </thead>
          <tbody>
            {referenceStats.map(r => (
              <tr key={r.label}>
                <td className="text-muted-foreground py-0.5">{r.label}</td>
                <td className="text-right font-display font-bold text-success">{naira(r.totals.cameIn)}</td>
                <td className="text-right font-display font-bold text-destructive">{naira(r.totals.spent)}</td>
                <td className={`text-right font-display font-bold ${r.totals.left < 0 ? 'text-destructive' : 'text-foreground'}`}>{signed(r.totals.left)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        )}
      </div>

      {/* Search + actions */}
      <div className="flex flex-wrap gap-2">
        <RecordedByFilter records={periodEntries} selected={recordedBy} onSelect={setRecordedBy} />
        <div className="relative flex-1 min-w-[180px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={isServiceFirstBusiness(store) ? "Search code, customer or service" : "Search product, category or receipt ID..."}
            className="w-full p-2.5 pl-9 rounded-lg bg-surface-2 border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary text-sm"
          />
        </div>
        {mayDelete && (
        <button
          onClick={() => setShowTrash(true)}
          className="relative px-3 py-1.5 rounded-lg bg-surface-2 border border-border text-[10px] font-display font-semibold text-muted-foreground hover:text-foreground flex flex-col items-center gap-0.5"
          title="Recently deleted"
        >
          <Trash2 className="w-4 h-4" />
          Deleted
          {trashCount > 0 && (
            <span className="absolute -top-1.5 -right-1.5 bg-primary text-primary-foreground text-[10px] font-bold rounded-full min-w-[18px] h-[18px] flex items-center justify-center px-1">
              {trashCount}
            </span>
          )}
        </button>
        )}
        <button
          onClick={() => exportHistoryPDF(store)}
          className="px-3 py-1.5 rounded-lg bg-surface-2 border border-border text-[10px] font-display font-semibold text-muted-foreground hover:text-foreground flex flex-col items-center gap-0.5"
          title="Export PDF"
        >
          <FileText className="w-4 h-4" />
          PDF
        </button>
        <button
          onClick={() => exportHistoryCSV(store)}
          className="px-3 py-1.5 rounded-lg bg-surface-2 border border-border text-[10px] font-display font-semibold text-muted-foreground hover:text-foreground flex flex-col items-center gap-0.5"
          title="Export CSV"
        >
          <FileSpreadsheet className="w-4 h-4" />
          Excel
        </button>
      </div>

      {/* Filter chips */}
      <div className="flex gap-1.5">
        {filters.map(f => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-display font-semibold border transition-colors ${
              filter === f.key
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-surface-2 text-muted-foreground border-border hover:text-foreground'
            }`}
          >
            <span>{f.icon}</span> {f.label}
          </button>
        ))}
      </div>

      {/* Entries */}
      <div className="space-y-2">
        {filtered.map(entry => (
          <div
            key={`${entry.type}-${entry.id}`}
            className="p-3 rounded-xl bg-card shadow-card border border-border flex items-center gap-3 hover:border-primary/30 transition-colors"
          >
            <div className="w-9 h-9 rounded-lg bg-surface-2 flex items-center justify-center text-muted-foreground shrink-0">
              {entry.icon}
            </div>
            <div
              className={`flex-1 min-w-0 ${entry.undone ? '' : 'cursor-pointer'}`}
              onClick={() => {
                if (entry.undone) return;
                if (entry.type === 'sale') setViewEntry(sheetItemFor(entry));
                else if (entry.type === 'expense') setViewEntry({ kind: 'expense', expense: entry.raw as Expense });
                else if (entry.type === 'restock') {
                  const r = entry.raw as Restock;
                  const batch = r.batchId
                    ? (store.restocks || []).filter(x => x.batchId === r.batchId)
                    : [r];
                  setViewBatch(batch);
                }
              }}
            >
              <p className={`font-display font-semibold text-sm truncate ${entry.undone ? 'line-through text-muted-foreground' : 'text-foreground'}`}>{entry.title}</p>
              <div className="flex flex-wrap items-center gap-2 mt-0.5">
                <span className={`text-[11px] truncate ${entry.undone ? 'text-warning font-semibold' : 'text-muted-foreground'}`} data-undone={entry.undone ? '' : undefined}>{entry.subtitle}</span>
                {/* Who did it. Name and the role they held at the time, so a
                    promotion later does not rewrite what happened. */}
                {recordedByLabel(entry) && (
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-surface-2 border border-border text-muted-foreground shrink-0">
                    {recordedByLabel(entry)}{entry.recordedByRole ? ` · ${entry.recordedByRole}` : ''}
                  </span>
                )}
                {entry.type === 'sale' && entry.code && (
                  <span className="text-[9px] font-mono px-1.5 py-0.5 bg-primary/10 text-primary border border-primary/20 rounded font-semibold">
                    {entry.code}
                  </span>
                )}
              </div>
              <p className="text-[10px] text-muted-foreground mt-0.5">{Number.isFinite(new Date(entry.date).getTime()) ? format(new Date(entry.date), 'EEE d MMM, h:mm a') : ''}</p>
            </div>
            <div className="text-right shrink-0">
              <p className={`font-display font-bold text-sm ${entry.amountColor} ${entry.undone ? 'line-through' : ''}`}>
                {entry.amount >= 0 ? '+' : '−'}₦{Math.abs(entry.amount).toLocaleString()}
              </p>
            </div>
            {mayDelete && (entry.type === 'sale' || entry.type === 'expense') && (
              isLaundryReceipt(entry) ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelId(entry)}
                  aria-label={`Undo ₦${entry.amount.toLocaleString()} payment`}
                  className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] font-bold text-primary hover:bg-primary/10"
                >
                  <Undo2 className="w-3.5 h-3.5" aria-hidden="true" /> Undo
                </button>
              ) : !entry.undone && (
                <button
                  onClick={() => setConfirmDelId(entry)}
                  title="Delete"
                  aria-label="Delete"
                  className="w-7 h-7 rounded-lg bg-destructive/10 hover:bg-destructive/20 text-destructive flex items-center justify-center border border-destructive/20 shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )
            )}
          </div>
        ))}
        {filtered.length === 0 && (
          <p className="text-center text-muted-foreground py-8">
            {entries.length === 0 ? 'No history yet' : 'No matching items'}
          </p>
        )}
      </div>

      {/* Out of the way, under everything: it reverses every sale, and it sat
          between the search box and the filters, one slip from a tap. */}
      {store.sales.some(sale => !laundryRefOf(sale)) && (
        <div className="pt-4 pb-2 text-center">
          <button onClick={handleClear} className="px-3 py-2 rounded-lg text-destructive text-xs font-display font-semibold hover:bg-destructive/10">
            Clear all sales
          </button>
        </div>
      )}

      {viewEntry && (
        <HistoryEntrySheet
          store={store}
          item={viewEntry}
          onClose={() => setViewEntry(null)}
          onReceipt={viewEntry.kind === 'expense' ? undefined : () => {
            setViewReceipt(viewEntry.kind === 'laundry' ? viewEntry.sale : viewEntry.sales);
            setViewEntry(null);
          }}
        />
      )}

      {viewReceipt && (
        <SaleReceipt store={store} sale={viewReceipt} onClose={() => setViewReceipt(null)} />
      )}

      {confirmClear && (
        <ConfirmAccessCode
          expectedCode={store.accessCode}
          title="Reverse all sales?"
          message={`This will move all ${store.sales.length} sale record${store.sales.length === 1 ? '' : 's'} to the trash, reverse their payments and debts, and return stock (recoverable for 7 days).`}
          confirmLabel="Reverse All Sales"
          onConfirm={doClear}
          onCancel={() => setConfirmClear(false)}
        />
      )}

      {confirmDelId && reversal && (
        <UndoPaymentSheet
          store={store}
          sale={confirmDelId.raw as Sale}
          code={confirmDelId.code}
          busy={reversing}
          onConfirm={reason => { void doUndoPayment(reason); }}
          onCancel={() => setConfirmDelId(null)}
        />
      )}
      {confirmDelId && !reversal && (
        <ConfirmAccessCode
          expectedCode={store.accessCode}
          title={`Delete this ${confirmDelId.type}?`}
          message={`${confirmDelId.title} — ₦${Math.abs(confirmDelId.amount).toLocaleString()}. It will be recoverable for 7 days.`}
          confirmLabel="Delete"
          onConfirm={doDeleteEntry}
          onCancel={() => setConfirmDelId(null)}
        />
      )}

      {showTrash && (
        <RecentlyDeleted store={store} onUpdate={onUpdate} onClose={() => setShowTrash(false)} />
      )}

      {viewBatch && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center p-3 animate-fade-in"
          onClick={() => setViewBatch(null)}
        ><ScrollLock />
          <div
            className="w-full max-w-md bg-card border border-border rounded-2xl shadow-2xl overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div>
                <h3 className="font-display font-bold text-foreground flex items-center gap-1.5"><Package className="w-4 h-4" /> Restock details</h3>
                <p className="text-[11px] text-muted-foreground">
                  {new Date(viewBatch[0].date).toLocaleString()}
                </p>
              </div>
              <button
                onClick={() => setViewBatch(null)}
                className="w-8 h-8 rounded-lg bg-surface-2 text-muted-foreground hover:text-foreground flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-2 max-h-[60vh] overflow-y-auto">
              <div className="flex items-center justify-between p-2.5 rounded-lg bg-surface-2 border border-border">
                <span className="text-xs text-muted-foreground font-display">Funded by</span>
                <span className="text-xs font-display font-semibold text-foreground">
                  {viewBatch[0].funding === 'new_money'
                    ? 'New money invested'
                    : viewBatch[0].funding === 'balance'
                    ? 'From balance'
                    : '—'}
                </span>
              </div>
              {viewBatch.map(r => (
                <div key={r.id} className="p-3 rounded-lg bg-surface-2 border border-border space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="font-display font-semibold text-sm text-foreground">{r.productName}</p>
                    <p className="font-display font-bold text-sm text-warning">
                      −₦{r.total.toLocaleString()}
                    </p>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {r.quantity} units × ₦{r.costPrice.toLocaleString()}
                  </p>
                  {restockStats[r.productId] && (
                    <div className="pt-2 border-t border-border/40 mt-1.5 grid grid-cols-3 gap-1.5 text-[10px] text-muted-foreground text-left">
                      <div className="p-1.5 rounded bg-black/10 border border-border/20">
                        <p className="font-semibold text-foreground">Same Day</p>
                        <p className="text-yellow-500 font-bold mt-0.5">{restockStats[r.productId].day} units</p>
                        <p className="text-[8px] mt-0.5">Total: ₦{restockStats[r.productId].dayCost.toLocaleString()}</p>
                      </div>
                      <div className="p-1.5 rounded bg-black/10 border border-border/20">
                        <p className="font-semibold text-foreground">Same Week</p>
                        <p className="text-yellow-500 font-bold mt-0.5">{restockStats[r.productId].week} units</p>
                        <p className="text-[8px] mt-0.5">Total: ₦{restockStats[r.productId].weekCost.toLocaleString()}</p>
                      </div>
                      <div className="p-1.5 rounded bg-black/10 border border-border/20">
                        <p className="font-semibold text-foreground">Same Month</p>
                        <p className="text-yellow-500 font-bold mt-0.5">{restockStats[r.productId].month} units</p>
                        <p className="text-[8px] mt-0.5">Total: ₦{restockStats[r.productId].monthCost.toLocaleString()}</p>
                      </div>
                    </div>
                  )}
                </div>
              ))}
              <div className="flex items-center justify-between pt-2 border-t border-border">
                <span className="font-display font-semibold text-sm text-foreground">Total</span>
                <span className="font-display font-bold text-base text-warning">
                  −₦{viewBatch.reduce((s, r) => s + r.total, 0).toLocaleString()}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
