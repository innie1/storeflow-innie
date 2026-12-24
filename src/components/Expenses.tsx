import { useEffect, useState, useMemo } from 'react';
import { StoreData, ExpenseCategory, Expense, ExpensePaidFrom, Restock, RecurringBill } from '@/types/store';
import { approveStaffExpense, canApproveStaffExpenses, expenseRecorders, filterExpenseBook, PAID_FROM_LABEL, pendingStaffExpenses, rejectStaffExpense, type ExpenseWho } from '@/lib/staff-expenses';
import { addExpense, deleteExpense, saveStore, EXPENSE_CATEGORIES, receiveStock, RestockFunding, addRecurringBill, deleteRecurringBill, toggleRecurringBill, markRecurringBillPaid } from '@/lib/store-data';
import { showToast } from '@/components/Toast';
import SupplySheet from '@/components/SupplySheet';
import ConsumableAsk from '@/components/ConsumableAsk';
import { isServiceShop } from '@/lib/flow-service-brain';
import { supplyList } from '@/lib/consumables';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { shopLaundryRecords } from '@/lib/shop-laundry';
import { supplyStock } from '@/lib/supply-stock';
import ConfirmAccessCode from '@/components/ConfirmAccessCode';
import { Banknote, ChevronDown, Droplets, Home, Lightbulb, Package, Receipt, RefreshCw, Truck, Users, Wallet, type LucideIcon, Shirt} from 'lucide-react';
import ScrollLock from '@/components/ScrollLock';
import { takeExpenseFormRequest } from '@/lib/expense-shortcut';
import { categoryFromName, COMMON_EXPENSE_NAMES } from '@/lib/expense-names';

/** The bills offered under Utilities; anything else can be typed by its own name. */
const UTILITY_NAMES = ['Light bill', 'Water', 'Internet', 'Generator fuel'];
import DateField from '@/components/DateField';
import LaundryExpenseFields from '@/components/LaundryExpenseFields';
import MeterNumber from '@/components/MeterNumber';
import { expenseItemKey, expensePurchaseNote, previousExpenseItems } from '@/lib/expense-purchases';
import { resolveBusinessType } from '@/lib/business-runtime';

interface ExpensesProps {
  store: StoreData;
  onUpdate: (store: StoreData) => void;
  currentUser?: { id?: string; name?: string; role?: string } | null;
}

const roleLabel = (role: string) => role.charAt(0).toUpperCase() + role.slice(1);

/** "Faith • Attendant" for a worker's expense; nothing for the owner's own. */
function recordedByLine(expense: Pick<Expense, 'recordedBy'>): string | null {
  const by = expense.recordedBy;
  if (!by || by.role === 'owner') return null;
  return `${by.name} • ${roleLabel(by.role)}`;
}

const CATEGORY_ICON: Record<ExpenseCategory, LucideIcon> = {
  Restock: Package,
  Consumables: Droplets,
  Rent: Home,
  Utilities: Lightbulb,
  Salaries: Users,
  // Separate from Salaries because it behaves differently: owed per shirt,
  // not per month.
  'Piece work': Shirt,
  Transport: Truck,
  // Stock lost or a debt forgiven: booked by the app, no money moved.
  Losses: Receipt,
  Other: Receipt,
};

function CategoryIcon({ category, className = 'w-3 h-3 inline-block -mt-0.5 mr-1' }: { category: ExpenseCategory; className?: string }) {
  const Icon = CATEGORY_ICON[category];
  return <Icon className={className} />;
}

export default function Expenses({ store, onUpdate, currentUser }: ExpensesProps) {
  const [showAdd, setShowAdd] = useState(false);
  // Opened from Record Expense on Home: straight to the form.
  useEffect(() => { if (takeExpenseFormRequest()) setShowAdd(true); }, []);
  const laundry = resolveBusinessType(store) === 'laundry';
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState<ExpenseCategory>(laundry ? 'Other' : 'Rent');
  // Until a category button is pressed, the name decides it: "Light bill"
  // is Utilities without anybody having to find the button.
  const [categoryChosen, setCategoryChosen] = useState(false);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  // For a salary: the month it pays for, when that is not the month it was paid in.
  const [payMonth, setPayMonth] = useState('');
  const [paidFrom, setPaidFrom] = useState<ExpensePaidFrom>('cash');
  const [filter, setFilter] = useState<ExpenseCategory | 'all'>('all');
  // Who entered it: everything, the owner's, the workers', or what waits -
  // and one worker in particular.
  const [who, setWho] = useState<ExpenseWho>('all');
  const [staffFilter, setStaffFilter] = useState('');
  const [confirmDel, setConfirmDel] = useState<Expense | null>(null);
  const [showRestock, setShowRestock] = useState(false);
  const [showSupplies, setShowSupplies] = useState(false);
  const serviceShop = isServiceShop(store);
  const hasTrackedSupplies = laundry && !store.staffDevice && Boolean(store.supplies?.some(item => item.stockCount && item.lowStockAt !== undefined));
  const laundryVersion = useShopLaundryVersion(hasTrackedSupplies);
  const lowSupplyCount = useMemo(() => {
    if (!serviceShop) return 0;
    const orders = hasTrackedSupplies ? shopLaundryRecords(store.accessCode) : [];
    return supplyList(store).filter(item => item.lowSince ||
      (hasTrackedSupplies && item.stockCount && item.lowStockAt !== undefined && supplyStock(item, store.expenses, orders).low)).length;
    // The order ledger can change without a StoreData update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, serviceShop, hasTrackedSupplies, laundryVersion]);
  const [restockQtys, setRestockQtys] = useState<Record<string, string>>({});
  const [restockFunding, setRestockFunding] = useState<RestockFunding>('balance');
  const [restockSearch, setRestockSearch] = useState('');
  const [selectedRestockBatch, setSelectedRestockBatch] = useState<{ expense: Expense; items: Restock[] } | null>(null);
  const [showBills, setShowBills] = useState(false);
  const [showAddBill, setShowAddBill] = useState(false);
  const [billLabel, setBillLabel] = useState('');
  const [billAmount, setBillAmount] = useState('');
  const [billCategory, setBillCategory] = useState<ExpenseCategory>('Rent');
  const [billCategoryChosen, setBillCategoryChosen] = useState(false);
  const [billFrequency, setBillFrequency] = useState<'weekly' | 'monthly'>('monthly');
  const [billDueDate, setBillDueDate] = useState('');
  const [confirmDelBill, setConfirmDelBill] = useState<RecurringBill | null>(null);

  const expenses = store.expenses || [];
  const expenseHistory = useMemo(() => laundry ? previousExpenseItems(store) : [], [laundry, store.expenses, store.staffExpenseRequests, store.supplies]);

  const sortedProducts = useMemo(
    () => [...store.products].sort((a, b) => a.quantity - b.quantity),
    [store.products],
  );

  const filteredRestockProducts = useMemo(() => {
    const q = restockSearch.trim().toLowerCase();
    if (!q) return sortedProducts;
    return sortedProducts.filter(p => p.name.toLowerCase().includes(q));
  }, [sortedProducts, restockSearch]);

  const restockTotal = useMemo(() => {
    return Object.entries(restockQtys).reduce((sum, [pid, qStr]) => {
      const q = Number(qStr);
      if (!q || q <= 0) return sum;
      const p = store.products.find(x => x.id === pid);
      return sum + q * (p?.costPrice || 0);
    }, 0);
  }, [restockQtys, store.products]);

  const handleSaveRestock = () => {
    const entries = Object.entries(restockQtys)
      .map(([productId, qStr]) => {
        const q = Number(qStr);
        if (!q || q <= 0) return null;
        const p = store.products.find(x => x.id === productId);
        if (!p) return null;
        return { productId, quantity: q, costPrice: p.costPrice };
      })
      .filter((e): e is { productId: string; quantity: number; costPrice: number } => e !== null);
    if (entries.length === 0) return showToast('Add at least one quantity', 'error');
    const updated = receiveStock(store, entries, restockFunding);
    onUpdate(updated);
    setRestockQtys({});
    setRestockSearch('');
    setRestockFunding('balance');
    setShowRestock(false);
    showToast(`Restocked ${entries.length} item${entries.length > 1 ? 's' : ''}`);
  };


  const { total, byCategory, byWho, filtered } = useMemo(() => {
    const total = expenses.reduce((s, e) => s + e.amount, 0);
    const byCategory = new Map<ExpenseCategory, number>();
    expenses.forEach(e => byCategory.set(e.category, (byCategory.get(e.category) || 0) + e.amount));
    const byWho = filterExpenseBook(expenses, who, staffFilter || undefined);
    // Newest first by the day it was spent, not the order it was typed in.
    const filtered = (filter === 'all' ? byWho : byWho.filter(e => e.category === filter))
      .slice()
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    return { total, byCategory, byWho, filtered };
  }, [expenses, filter, who, staffFilter]);

  const handleAdd = () => {
    const amt = Number(amount);
    if (!amt || amt <= 0) return showToast('Enter a valid amount', 'error');
    if (!date) return showToast('Pick a date', 'error');
    if ((laundry || category === 'Other') && !note.trim()) return showToast('A note is required for "Other" expenses', 'error');
    const iso = new Date(date + 'T12:00:00').toISOString();
    const description = laundry && category === 'Consumables' ? expensePurchaseNote(note, quantity, unit) : note.trim();
    if (description === null) return showToast('Enter a positive quantity and a unit, or leave the quantity blank.', 'error');
    const updated = addExpense(store, { amount: amt, category, date: iso, note: description || undefined, paidFrom, ...(laundry && { categoryConfirmed: true }), ...(category === 'Salaries' && payMonth && { payMonth }) });
    onUpdate(updated);
    setAmount('');
    setNote('');
    setPayMonth('');
    setPaidFrom('cash');
    setCategory(laundry ? 'Other' : 'Rent');
    setQuantity('');
    setUnit('');
    setCategoryChosen(false);
    setDate(new Date().toISOString().slice(0, 10));
    setShowAdd(false);
    showToast('Expense added');
  };

  const nameExpense = (value: string) => {
    setNote(value);
    const remembered = expenseHistory.find(item => expenseItemKey(item.name) === expenseItemKey(value));
    const named = remembered?.category || categoryFromName(value);
    if (!categoryChosen && (named || laundry)) setCategory(named || 'Other');
  };

  const handleDelete = (e: Expense) => {
    setConfirmDel(e);
  };

  const doDelete = () => {
    if (!confirmDel) return;
    onUpdate(deleteExpense(store, confirmDel.id));
    setConfirmDel(null);
    showToast('Expense deleted');
  };

  const recurringBills = store.recurringBills || [];

  // Workers' expenses waiting for the owner. Not in the book yet, so not in
  // any total on this page.
  const allWaiting = pendingStaffExpenses(store);
  const waiting = staffFilter ? allWaiting.filter(item => item.recordedBy.staffId === staffFilter) : allWaiting;
  const recorders = expenseRecorders(store);
  const filtering = who !== 'all' || !!staffFilter || filter !== 'all';
  const viewTotal = filtered.reduce((sum, e) => sum + e.amount, 0);
  const canDecide = canApproveStaffExpenses(currentUser);
  const approver = { id: currentUser?.id, name: currentUser?.name || 'Owner', role: currentUser?.role || 'owner' };
  const decideStaffExpense = (id: string, approve: boolean) => {
    const next = approve ? approveStaffExpense(store, id, approver) : rejectStaffExpense(store, id, approver);
    if (next === store) return;
    saveStore(next);
    onUpdate(next);
    showToast(approve ? 'Expense approved' : 'Expense rejected');
  };

  const handleAddBill = () => {
    const amt = Number(billAmount);
    if (!billLabel.trim()) return showToast('Give this bill a name', 'error');
    if (!amt || amt <= 0) return showToast('Enter a valid amount', 'error');
    if (!billDueDate) return showToast('Pick the next due date', 'error');
    const nextDueDate = new Date(billDueDate + 'T12:00:00').toISOString();
    const updated = addRecurringBill(store, { label: billLabel.trim(), amount: amt, category: billCategory, frequency: billFrequency, nextDueDate });
    onUpdate(updated);
    setBillLabel('');
    setBillAmount('');
    setBillCategory('Rent');
    setBillCategoryChosen(false);
    setBillFrequency('monthly');
    setBillDueDate('');
    setShowAddBill(false);
    showToast('Recurring bill added — you\u2019ll get a reminder starting 3 days before it\u2019s due');
  };

  const handleMarkBillPaid = (bill: RecurringBill) => {
    onUpdate(markRecurringBillPaid(store, bill.id, bill.nextDueDate));
    showToast(`${bill.label} marked as paid — logged as an expense`);
  };

  const handleToggleBill = (bill: RecurringBill) => {
    onUpdate(toggleRecurringBill(store, bill.id));
  };

  const handleDeleteBill = () => {
    if (!confirmDelBill) return;
    onUpdate(deleteRecurringBill(store, confirmDelBill.id));
    setConfirmDelBill(null);
    showToast('Recurring bill removed');
  };

  const renderWaiting = () => (
    <div className="p-3.5 rounded-xl bg-amber-500/5 border border-amber-500/30 space-y-2">
      <p className="font-display font-bold text-sm">Waiting for approval ({waiting.length})</p>
      <p className="text-[10px] text-muted-foreground -mt-1.5">Not counted in your totals until approved.</p>
      {waiting.map(item => (
        <div key={item.id} data-focus={`expense:${item.id}`} className="p-2.5 rounded-lg bg-card border border-border">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-display font-semibold text-sm truncate"><CategoryIcon category={item.category} />{item.note}</p>
              <p className="text-[11px] text-muted-foreground">
                {item.category} · {PAID_FROM_LABEL[item.paidFrom]} · {new Date(item.date).toLocaleDateString()}
              </p>
              <p className="text-[11px] text-muted-foreground">
                Recorded by {item.recordedBy.name} • {roleLabel(item.recordedBy.role)}, {new Date(item.recordedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
              </p>
            </div>
            <p className="font-display font-bold text-sm shrink-0">₦{item.amount.toLocaleString()}</p>
          </div>
          {canDecide ? (
            <div className="mt-2 grid grid-cols-2 gap-2">
              <button onClick={() => decideStaffExpense(item.id, false)} className="h-9 rounded-lg bg-surface-2 border border-border text-xs font-display font-bold">Reject</button>
              <button onClick={() => decideStaffExpense(item.id, true)} className="h-9 rounded-lg bg-success text-success-foreground text-xs font-display font-bold">Approve</button>
            </div>
          ) : (
            <p className="mt-1.5 text-[10px] text-muted-foreground">Waiting for the owner.</p>
          )}
        </div>
      ))}
    </div>
  );

  const inputClass = "w-full p-2.5 rounded-lg bg-surface-2 border border-border text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary text-sm";

  return (
    <div className="animate-fade-in space-y-4">
      {/* Summary */}
      <div className="p-4 rounded-xl bg-card border border-border">
        <p className="text-xs text-muted-foreground mb-1">Total Expenses</p>
        <p className="font-display font-bold text-2xl text-destructive">₦{total.toLocaleString()}</p>
        {/* Only what money went on: eight tiles of ₦0 said nothing. */}
        <div className="grid grid-cols-3 gap-1.5 mt-3">
          {EXPENSE_CATEGORIES.filter(cat => (byCategory.get(cat) || 0) > 0).map(cat => {
            const v = byCategory.get(cat) || 0;
            return (
              <div key={cat} className="p-1.5 rounded-lg bg-surface-2 text-center">
                <p className="text-[10px] text-muted-foreground truncate"><CategoryIcon category={cat} />{cat}</p>
                <p className="text-xs font-display font-semibold text-foreground">₦{v.toLocaleString()}</p>
              </div>
            );
          })}
        </div>
      </div>

      {who !== 'pending' && waiting.length > 0 && renderWaiting()}

      {/* Add buttons */}
      {/* Where money is already the point. Never over a job, never twice in
          a fortnight, and closing it counts as an answer. */}
      {serviceShop && <ConsumableAsk store={store} onUpdate={onUpdate} />}

      <div className="grid grid-cols-2 gap-2">
        <button
          onClick={() => setShowAdd(true)}
          className="p-3 rounded-lg bg-primary text-primary-foreground font-display font-semibold text-sm hover:opacity-90"
        >
          + New Expense
        </button>
        {serviceShop ? (
          <button
            onClick={() => setShowSupplies(true)}
            className="p-3 rounded-lg bg-success text-success-foreground font-display font-semibold text-sm hover:opacity-90 relative"
          >
            <Droplets className="w-3.5 h-3.5 inline-block -mt-0.5 mr-1" /> Supplies
            {lowSupplyCount > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full bg-amber-500 text-background text-[10px] font-black flex items-center justify-center">
                {lowSupplyCount}
              </span>
            )}
          </button>
        ) : (
          <button
            onClick={() => setShowRestock(true)}
            className="p-3 rounded-lg bg-success text-success-foreground font-display font-semibold text-sm hover:opacity-90"
          >
            <Package className="w-3.5 h-3.5" /> Restock Items
          </button>
        )}
      </div>

      {/* Recurring Bills */}
      <div className="rounded-xl bg-card border border-border overflow-hidden">
        <button
          onClick={() => setShowBills(!showBills)}
          className="w-full p-3.5 flex items-center justify-between text-left cursor-pointer"
        >
          <div className="flex items-center gap-2">
            <RefreshCw className="w-4 h-4 text-muted-foreground" />
            <div>
              <p className="font-display font-bold text-sm">Recurring Bills</p>
              <p className="text-[10px] text-muted-foreground">
                {recurringBills.filter(b => b.active).length > 0
                  ? `${recurringBills.filter(b => b.active).length} active — reminders 3 days before due`
                  : 'Rent, subscriptions — get reminded before they\'re due'}
              </p>
            </div>
          </div>
          <ChevronDown className={`w-4 h-4 shrink-0 text-muted-foreground transition-transform ${showBills ? 'rotate-180' : ''}`} aria-hidden />
        </button>
        {showBills && (
          <div className="px-3.5 pb-3.5 space-y-2 border-t border-border/60 pt-3">
            {recurringBills.length === 0 && (
              <p className="text-xs text-muted-foreground text-center py-2">No recurring bills yet.</p>
            )}
            {recurringBills.map(bill => {
              const d = Math.ceil((new Date(bill.nextDueDate).getTime() - Date.now()) / 86400000);
              return (
                <div key={bill.id} className={`p-2.5 rounded-lg border ${bill.active ? 'bg-surface-2 border-border' : 'bg-surface-2/40 border-border/40 opacity-60'}`}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-display font-semibold text-sm truncate"><CategoryIcon category={bill.category} />{bill.label}</p>
                      <p className="text-[10px] text-muted-foreground">
                        ₦{bill.amount.toLocaleString()} · {bill.frequency} ·{' '}
                        {bill.active ? (
                          <span className={d < 0 ? 'text-destructive font-semibold' : d <= 3 ? 'text-warning font-semibold' : ''}>
                            {d < 0 ? `overdue ${-d}d` : d === 0 ? 'due today' : `due in ${d}d`}
                          </span>
                        ) : 'paused'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {bill.active && (
                        <button
                          onClick={() => handleMarkBillPaid(bill)}
                          className="px-2 py-1 rounded bg-success/15 text-success text-[10px] font-display font-bold hover:bg-success/25"
                        >
                          ✓ Paid
                        </button>
                      )}
                      <button
                        onClick={() => handleToggleBill(bill)}
                        className="px-2 py-1 rounded bg-surface-3 text-[10px] font-display font-semibold hover:bg-surface-2"
                      >
                        {bill.active ? 'Pause' : 'Resume'}
                      </button>
                      <button
                        onClick={() => setConfirmDelBill(bill)}
                        className="p-1 rounded text-destructive hover:bg-destructive/10"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {!showAddBill ? (
              <button
                onClick={() => setShowAddBill(true)}
                className="w-full p-2 rounded-lg bg-primary/10 text-primary text-xs font-display font-bold hover:bg-primary/20"
              >
                + Add Recurring Bill
              </button>
            ) : (
              <div className="space-y-2 p-2.5 rounded-lg bg-surface-2 border border-border">
                <input
                  value={billLabel}
                  onChange={e => {
                    setBillLabel(e.target.value);
                    const named = categoryFromName(e.target.value);
                    if (named && !billCategoryChosen) setBillCategory(named);
                  }}
                  placeholder="e.g. Shop Rent, Light bill"
                  className={inputClass}
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    value={billAmount}
                    onChange={e => setBillAmount(e.target.value)}
                    placeholder="Amount ₦"
                    className={inputClass}
                  />
                  <select value={billCategory} onChange={e => { setBillCategory(e.target.value as ExpenseCategory); setBillCategoryChosen(true); }} className={inputClass}>
                    {EXPENSE_CATEGORIES.filter(c => c !== 'Restock' && (serviceShop || c !== 'Consumables')).map(cat => <option key={cat} value={cat}>{cat}</option>)}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select value={billFrequency} onChange={e => setBillFrequency(e.target.value as 'weekly' | 'monthly')} className={inputClass}>
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                  </select>
                  <DateField
                    value={billDueDate}
                    onChange={setBillDueDate}
                    placeholder="Next due date"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => setShowAddBill(false)} className="p-2 rounded-lg bg-surface-3 text-xs font-display font-semibold">Cancel</button>
                  <button onClick={handleAddBill} className="p-2 rounded-lg bg-primary text-primary-foreground text-xs font-display font-bold">Save Bill</button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {confirmDelBill && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm" onClick={() => setConfirmDelBill(null)}><ScrollLock />
          <div className="w-full max-w-sm bg-card border border-border rounded-xl p-5 space-y-3" onClick={e => e.stopPropagation()}>
            <p className="font-display font-bold text-sm">Remove "{confirmDelBill.label}"?</p>
            <p className="text-xs text-muted-foreground">You won't get reminders for this bill anymore.</p>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setConfirmDelBill(null)} className="p-2 rounded-lg bg-surface-2 text-xs font-display font-semibold">Cancel</button>
              <button onClick={handleDeleteBill} className="p-2 rounded-lg bg-destructive text-destructive-foreground text-xs font-display font-bold">Remove</button>
            </div>
          </div>
        </div>
      )}

      {/* Who entered it */}
      <div className="flex flex-wrap items-center gap-1.5">
        {([
          ['all', 'All'],
          ['owner', 'Owner'],
          ['staff', 'Staff'],
          ['pending', `Pending (${allWaiting.length})`],
        ] as [ExpenseWho, string][]).map(([value, label]) => (
          <button
            key={value}
            onClick={() => setWho(value)}
            className={`px-2.5 py-1 rounded-md text-xs font-display font-semibold border transition-colors ${
              who === value ? 'bg-foreground text-background border-foreground' : 'bg-surface-2 text-muted-foreground border-border hover:text-foreground'
            }`}
          >
            {label}
          </button>
        ))}
        {recorders.length > 0 && (
          <select
            aria-label="Filter by employee"
            value={staffFilter}
            onChange={e => { setStaffFilter(e.target.value); if (e.target.value && who === 'owner') setWho('all'); }}
            className="h-7 px-2 rounded-md bg-surface-2 border border-border text-xs font-display font-semibold text-foreground"
          >
            <option value="">Every employee</option>
            {recorders.map(by => <option key={by.staffId} value={by.staffId}>{by.name}</option>)}
          </select>
        )}
      </div>

      {/* Filter chips. Not for what waits: it is not in the book yet. */}
      {who !== 'pending' && <div className="flex flex-wrap gap-1.5">
        <button
          onClick={() => setFilter('all')}
          className={`px-2.5 py-1 rounded-md text-xs font-display font-semibold border transition-colors ${
            filter === 'all' ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 text-muted-foreground border-border hover:text-foreground'
          }`}
        >
          All ({byWho.length})
        </button>
        {EXPENSE_CATEGORIES.map(cat => {
          const count = byWho.filter(e => e.category === cat).length;
          if (count === 0) return null;
          return (
            <button
              key={cat}
              onClick={() => setFilter(cat)}
              className={`px-2.5 py-1 rounded-md text-xs font-display font-semibold border transition-colors ${
                filter === cat ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 text-muted-foreground border-border hover:text-foreground'
              }`}
            >
              <CategoryIcon category={cat} />{cat} ({count})
            </button>
          );
        })}
      </div>}

      {filtering && who !== 'pending' && (
        <p className="text-xs text-muted-foreground">
          {filtered.length} {filtered.length === 1 ? 'expense' : 'expenses'} · ₦{viewTotal.toLocaleString()} in this view
        </p>
      )}

      {/* Expense list */}
      <div className="space-y-2">
        {who === 'pending' ? (
          waiting.length > 0 ? renderWaiting() : (
            <p className="text-center text-muted-foreground py-8 text-sm">Nothing waiting for approval.</p>
          )
        ) : filtered.length === 0 ? (
          <p className="text-center text-muted-foreground py-8 text-sm">
            {expenses.length === 0 ? 'No expenses yet. Tap "New Expense" to add one.' : 'No expenses match this filter.'}
          </p>
        ) : (
          filtered.map(e => {
            const isRestock = e.category === 'Restock' || e.source === 'restock';
            return (
              <div
                key={e.id}
                onClick={() => {
                  if (isRestock) {
                    const items = (store.restocks || []).filter(r => r.batchId === e.restockBatchId);
                    setSelectedRestockBatch({ expense: e, items });
                  }
                }}
                className={`p-3 rounded-lg bg-card border border-border flex items-center gap-3 transition-colors ${
                  isRestock ? 'cursor-pointer hover:bg-surface-2/30 hover:border-success/30' : ''
                }`}
              >
                <div><CategoryIcon category={e.category} className="w-6 h-6 text-muted-foreground" /></div>
                <div className="flex-1 min-w-0 text-left">
                  <div className="flex items-center gap-2 flex-wrap">
                    {/* What was bought by its own name, with its group as a tag: "Light bill · Utilities". */}
                    <span className="font-display font-semibold text-sm truncate">{e.note && e.source !== 'restock' ? e.note : e.category}</span>
                    {e.note && e.source !== 'restock' && <span className="text-[9px] uppercase px-1.5 py-0.5 rounded bg-surface-2 text-muted-foreground border border-border">{e.category}</span>}
                    {e.source === 'restock' && (
                      <span className="text-[9px] uppercase px-1.5 py-0.5 rounded bg-success/10 text-success border border-success/20">Auto</span>
                    )}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {new Date(e.date).toLocaleDateString()} {new Date(e.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                  {e.note && e.source === 'restock' && <p className="text-xs text-muted-foreground truncate mt-0.5">{e.note}</p>}
                  {(recordedByLine(e) || (e.paidFrom && e.paidFrom !== 'cash')) && (
                    <p className="text-[10px] text-muted-foreground mt-0.5">
                      {recordedByLine(e) && <>Recorded by {recordedByLine(e)}</>}
                      {recordedByLine(e) && e.paidFrom && e.paidFrom !== 'cash' && ' · '}
                      {e.paidFrom && e.paidFrom !== 'cash' && <>Paid from {PAID_FROM_LABEL[e.paidFrom].toLowerCase()}</>}
                    </p>
                  )}
                </div>
                <div className="text-right">
                  <p className="font-display font-bold text-destructive">₦{e.amount.toLocaleString()}</p>
                  <button
                    onClick={(evt) => { evt.stopPropagation(); handleDelete(e); }}
                    className="text-[10px] text-muted-foreground hover:text-destructive mt-0.5"
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Add Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-40 flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm" onClick={() => setShowAdd(false)}><ScrollLock />
          <div className="w-full max-w-md bg-card border border-border rounded-xl p-5 animate-slide-up max-h-[90dvh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-display font-bold text-lg">New Expense</h3>
              <button onClick={() => setShowAdd(false)} className="text-muted-foreground hover:text-foreground text-xl">×</button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-[10px] text-muted-foreground uppercase">Amount (₦)</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                  placeholder="0"
                  className={inputClass}
                  autoFocus
                />
              </div>
              <MeterNumber store={store} category={category} note={note} onUpdate={onUpdate} />
              {laundry ? (
                <LaundryExpenseFields history={expenseHistory} name={note} quantity={quantity} unit={unit} onName={nameExpense} onQuantity={setQuantity} onUnit={setUnit}
                  onPick={item => { setNote(item.name); setCategory(item.category); setCategoryChosen(true); setQuantity(item.quantity === undefined ? '' : String(item.quantity)); setUnit(item.unit || ''); }}
                  inputClass={inputClass} placeholder="e.g. Nylon for packaging" consumable={category === 'Consumables'} />
              ) : <div>
                <label className="text-[10px] text-muted-foreground uppercase">
                  What was it for? {category === 'Other' ? <span className="text-destructive">(required)</span> : ''}
                </label>
                <input
                  value={note}
                  onChange={e => nameExpense(e.target.value)}
                  placeholder={category === 'Other' ? 'Explain what this expense is for' : 'e.g. Light bill, Soap, Diesel'}
                  className={inputClass}
                />
                <div className="flex flex-wrap gap-1.5 mt-1.5">
                  {COMMON_EXPENSE_NAMES.map(item => (
                    <button
                      key={item.name}
                      type="button"
                      onClick={() => { setNote(item.name); setCategory(item.category); setCategoryChosen(false); }}
                      className={`px-2 py-1 rounded-full text-[11px] border transition-colors ${
                        note === item.name ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 text-foreground border-border hover:border-primary/30'
                      }`}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
                {category === 'Other' && !note.trim() && (
                  <p className="text-[10px] text-destructive mt-1">This expense must be explained.</p>
                )}
              </div>}
              <div>
                <label className="text-[10px] text-muted-foreground uppercase">Category</label>
                {!categoryChosen && categoryFromName(note) === category && (
                  <p className="text-[10px] text-muted-foreground mb-1">Filed as {category} from the name. Tap another to change it.</p>
                )}
                {/* Utilities is a group: each bill is bought by its own name and counted under it. */}
                {category === 'Utilities' && (
                  <div className="flex flex-wrap gap-1.5 mb-1.5">
                    {UTILITY_NAMES.map(name => (
                      <button key={name} type="button" onClick={() => setNote(name)}
                        className={`px-2 py-1 rounded-full text-[11px] border ${note === name ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 text-foreground border-border'}`}>
                        {name}
                      </button>
                    ))}
                  </div>
                )}
                {laundry ? (
                  <select aria-label="Expense category" className={inputClass} value={category} onChange={event => { setCategory(event.target.value as ExpenseCategory); setCategoryChosen(true); }}>
                    {EXPENSE_CATEGORIES.filter(cat => cat !== 'Restock').map(cat => <option key={cat}>{cat}</option>)}
                  </select>
                ) : <div className="grid grid-cols-3 gap-1.5">
                  {EXPENSE_CATEGORIES.filter(cat => !serviceShop || cat !== 'Restock').map(cat => (
                    <button
                      key={cat}
                      onClick={() => { setCategory(cat); setCategoryChosen(true); }}
                      className={`p-2 rounded-lg text-xs font-display font-semibold border transition-colors ${
                        category === cat ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 text-foreground border-border hover:border-primary/30'
                      }`}
                    >
                      <CategoryIcon category={cat} />{cat}
                    </button>
                  ))}
                </div>}
              </div>
              {category === 'Salaries' && (
                <div>
                  <label className="text-[10px] text-muted-foreground uppercase">Pay for which month</label>
                  <input type="month" aria-label="Pay for which month" value={payMonth || date.slice(0, 7)} onChange={e => setPayMonth(e.target.value)} className={inputClass} />
                </div>
              )}
              <div>
                <label className="text-[10px] text-muted-foreground uppercase">Date</label>
                <DateField
                  value={date}
                  onChange={setDate}
                />
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground uppercase">Paid from</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(Object.keys(PAID_FROM_LABEL) as ExpensePaidFrom[]).map(source => (
                    <button
                      key={source}
                      type="button"
                      onClick={() => setPaidFrom(source)}
                      className={`p-2 rounded-lg text-xs font-display font-semibold border transition-colors ${
                        paidFrom === source ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 text-foreground border-border hover:border-primary/30'
                      }`}
                    >
                      {PAID_FROM_LABEL[source]}
                    </button>
                  ))}
                </div>
              </div>
              <button onClick={handleAdd} className="w-full p-2.5 rounded-lg bg-primary text-primary-foreground font-display font-semibold hover:opacity-90">
                Save Expense
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmDel && (
        <ConfirmAccessCode
          expectedCode={store.accessCode}
          title="Delete this expense?"
          message={`${confirmDel.category} • ₦${confirmDel.amount.toLocaleString()}${confirmDel.source === 'restock' ? ' — auto-created from a restock' : ''}. Enter your store access code to confirm.`}
          confirmLabel="Delete Expense"
          onConfirm={doDelete}
          onCancel={() => setConfirmDel(null)}
        />
      )}

      {showSupplies && (
        <SupplySheet
          store={store}
          onUpdate={onUpdate}
          onClose={() => setShowSupplies(false)}
          canSeeMoney
          showToast={showToast}
        />
      )}

      {/* Restock Modal */}
      {showRestock && (
        <div className="fixed inset-0 z-40 flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm" onClick={() => setShowRestock(false)}><ScrollLock />
          <div className="w-full max-w-lg bg-card border border-border rounded-xl p-5 animate-slide-up max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-display font-bold text-lg"><Package className="w-4 h-4 inline-block -mt-0.5 mr-1.5" />Restock Items</h3>
              <button onClick={() => setShowRestock(false)} className="text-muted-foreground hover:text-foreground text-xl">×</button>
            </div>
            <p className="text-xs text-muted-foreground mb-2">
              Items sorted by stock level — lowest first. Add quantities to restock.
            </p>
            <input
              value={restockSearch}
              onChange={e => setRestockSearch(e.target.value)}
              placeholder="Search products..."
              className={`${inputClass} mb-2`}
            />
            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
              {filteredRestockProducts.map(p => {
                const qStr = restockQtys[p.id] || '';
                const q = Number(qStr) || 0;
                const lineTotal = q * p.costPrice;
                const isLow = p.quantity <= 5;
                const isEmpty = p.quantity <= 0;
                return (
                  <div key={p.id} className={`p-2 rounded-lg border ${isEmpty ? 'bg-destructive/10 border-destructive/30' : isLow ? 'bg-warning/10 border-warning/30' : 'bg-surface-2 border-border'}`}>
                    <div className="flex items-center gap-2">
                      <div className="flex-1 min-w-0">
                        <p className="font-display font-semibold text-sm truncate">{p.name}</p>
                        <p className="text-[10px] text-muted-foreground">
                          Stock: <span className={isEmpty ? 'text-destructive font-bold' : isLow ? 'text-warning font-bold' : 'text-foreground'}>{p.quantity}</span>
                          {' • '}Cost: ₦{p.costPrice.toLocaleString()}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => setRestockQtys({ ...restockQtys, [p.id]: String(Math.max(0, q - 1)) })}
                          className="w-7 h-7 rounded bg-surface-3 hover:bg-surface-2 text-sm"
                        >
                          −
                        </button>
                        <input
                          type="number"
                          min="0"
                          value={qStr}
                          onChange={e => setRestockQtys({ ...restockQtys, [p.id]: e.target.value })}
                          placeholder="0"
                          className="w-14 text-center text-sm bg-surface-3 border border-border rounded p-1"
                        />
                        <button
                          onClick={() => setRestockQtys({ ...restockQtys, [p.id]: String(q + 1) })}
                          className="w-7 h-7 rounded bg-surface-3 hover:bg-surface-2 text-sm"
                        >
                          +
                        </button>
                      </div>
                    </div>
                    {q > 0 && (
                      <p className="text-[10px] text-right text-primary mt-1">+ ₦{lineTotal.toLocaleString()}</p>
                    )}
                  </div>
                );
              })}
              {filteredRestockProducts.length === 0 && (
                <p className="text-center text-muted-foreground text-sm py-6">No products found</p>
              )}
            </div>

            <div className="pt-3 mt-2 border-t border-border space-y-2">
              <div className="flex justify-between items-center">
                <span className="text-sm text-muted-foreground">Grand total</span>
                <span className="font-display font-bold text-primary">₦{restockTotal.toLocaleString()}</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => setRestockFunding('balance')}
                  className={`p-2 rounded-lg text-xs font-display font-semibold border ${
                    restockFunding === 'balance' ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 text-foreground border-border'
                  }`}
                >
                  <Wallet className="w-3.5 h-3.5 inline-block -mt-0.5 mr-1" />From Balance
                </button>
                <button
                  onClick={() => setRestockFunding('new_money')}
                  className={`p-2 rounded-lg text-xs font-display font-semibold border ${
                    restockFunding === 'new_money' ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 text-foreground border-border'
                  }`}
                >
                  <Banknote className="w-3.5 h-3.5 inline-block -mt-0.5 mr-1" />New Money
                </button>
              </div>
              <button
                onClick={handleSaveRestock}
                disabled={restockTotal <= 0}
                className="w-full p-2.5 rounded-lg bg-success text-success-foreground font-display font-semibold text-sm hover:opacity-90 disabled:opacity-40"
              >
                ✓ Save Restock
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedRestockBatch && (
        <div className="fixed inset-0 z-40 flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm" onClick={() => setSelectedRestockBatch(null)}><ScrollLock />
          <div className="w-full max-w-md bg-card border border-border rounded-xl p-5 animate-slide-up max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-3">
              <h3 className="font-display font-bold text-base flex items-center gap-2 text-success">
                <span className="flex items-center gap-1.5"><Package className="w-3.5 h-3.5" /> Restock Batch Details</span>
              </h3>
              <button onClick={() => setSelectedRestockBatch(null)} className="text-muted-foreground hover:text-foreground text-xl">×</button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-3 pr-1 text-left">
              {/* Summary Metadata */}
              <div className="p-3 bg-surface-2 rounded-lg border border-border text-xs space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Date & Time:</span>
                  <span className="font-semibold text-foreground">
                    {new Date(selectedRestockBatch.expense.date).toLocaleDateString()} {new Date(selectedRestockBatch.expense.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Funding Source:</span>
                  <span className="font-semibold text-primary">
                    {selectedRestockBatch.items[0]?.funding === 'new_money' ? 'New Money Capital' : 'Store Cash Balance'}
                  </span>
                </div>
                <div className="flex justify-between pt-1.5 border-t border-border/60">
                  <span className="text-muted-foreground font-semibold">Total Amount:</span>
                  <span className="font-bold text-success">₦{selectedRestockBatch.expense.amount.toLocaleString()}</span>
                </div>
              </div>

              {/* Products List */}
              <div>
                <h4 className="text-[10px] text-muted-foreground uppercase font-bold tracking-wider mb-1.5">Restocked Products</h4>
                <div className="space-y-1.5">
                  {selectedRestockBatch.items.length > 0 ? (
                    selectedRestockBatch.items.map((item, idx) => (
                      <div key={item.id || idx} className="p-2 rounded-lg bg-surface-2/60 border border-border/50 flex justify-between items-center text-xs">
                        <div className="min-w-0 flex-1 pr-2">
                          <p className="font-semibold text-foreground truncate">{item.productName}</p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            Qty: <span className="text-foreground font-medium">{item.quantity}</span> · Cost: ₦{item.costPrice.toLocaleString()} each
                          </p>
                        </div>
                        <span className="font-display font-bold text-primary text-right shrink-0">
                          ₦{item.total.toLocaleString()}
                        </span>
                      </div>
                    ))
                  ) : (
                    <div className="p-3 bg-surface-2 rounded-lg border border-border/40 text-center text-xs text-muted-foreground">
                      No specific product logs found for this batch. The restock note states:
                      <p className="italic mt-1 text-foreground">"{selectedRestockBatch.expense.note}"</p>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="pt-3 mt-3 border-t border-border">
              <button
                onClick={() => setSelectedRestockBatch(null)}
                className="w-full p-2 rounded-lg bg-surface-2 hover:bg-surface-3 border border-border text-xs font-display font-semibold transition-colors"
              >
                Close Details
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
