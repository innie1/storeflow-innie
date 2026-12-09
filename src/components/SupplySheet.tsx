import { useMemo, useRef, useState } from 'react';
import { Droplets, Plus, X } from 'lucide-react';
import type { StoreData, SupplyItem } from '@/types/store';
import { loadStore, saveStoreDurably } from '@/lib/store-data';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { shopLaundryRecords } from '@/lib/shop-laundry';
import { saveSupplyStockSettings, stockUnits, supplyStock } from '@/lib/supply-stock';
import { expenseItemKey, expensePurchaseNote, previousExpenseItems } from '@/lib/expense-purchases';
import { resolveBusinessType } from '@/lib/business-runtime';
import {
  consumablesSpend,
  markSupplyPurchased,
  reportSupplyLow,
  supplyId,
  supplyList,
} from '@/lib/consumables';

/**
 * Soap, starch, diesel — what the shop uses up doing the work.
 *
 * Two jobs, deliberately kept apart. Anyone can say "we have run out of
 * bleach", because the person who reaches for the empty bottle is usually not
 * the person who pays for it, and making them fetch the owner is how a shop
 * ends up washing without bleach. Recording what it cost is the owner's, and
 * is the only half that touches money.
 */

interface Props {
  store: StoreData;
  onUpdate: (store: StoreData) => void;
  onClose: () => void;
  /** False for staff without permission to see costs. */
  canSeeMoney: boolean;
  actorName?: string;
  showToast: (message: string, tone?: 'success' | 'info' | 'error') => void;
}

function sinceLabel(iso?: string): string {
  if (!iso) return '';
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'since yesterday';
  return `${days} days`;
}

export default function SupplySheet({ store, onUpdate, onClose, canSeeMoney, actorName, showToast }: Props) {
  const supplies = useMemo(() => supplyList(store), [store]);
  const [buying, setBuying] = useState<SupplyItem | null>(null);
  const [amount, setAmount] = useState('');
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState('');
  const [unitsPerPack, setUnitsPerPack] = useState('');
  const [counting, setCounting] = useState<SupplyItem | null>(null);
  const [count, setCount] = useState('');
  const [countUnit, setCountUnit] = useState('');
  const [lowAt, setLowAt] = useState('');
  const [perOrder, setPerOrder] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const laundry = resolveBusinessType(store) === 'laundry';
  const canCount = laundry && canSeeMoney && !store.staffDevice;
  const laundryVersion = useShopLaundryVersion(canCount);
  const save = async (update: (latest: StoreData) => StoreData) => {
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    try {
      const next = update(loadStore(store.accessCode) || store);
      await saveStoreDurably(next);
      onUpdate(next);
      return true;
    } catch {
      showToast('Could not save supplies on this phone. Try again.', 'error');
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUnit, setNewUnit] = useState('');

  const spend = useMemo(() => consumablesSpend(store, 30), [store]);
  // The version changes when the order ledger changes independently of StoreData.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const orders = useMemo(() => canCount ? shopLaundryRecords(store.accessCode) : [], [canCount, store.accessCode, laundryVersion]);
  const balances = useMemo(() => new Map(supplies.filter(item => item.stockCount)
    .map(item => [item.id, supplyStock(item, store.expenses, orders)])), [supplies, store.expenses, orders]);
  const lowCount = supplies.filter(item => item.lowSince || (canCount && balances.get(item.id)?.low)).length;
  const packQuantity = Number(quantity);
  const packSize = Number(unitsPerPack);
  const validPack = stockUnits(packQuantity) && packQuantity > 0 && stockUnits(packSize) && packSize > 0 && stockUnits(packQuantity * packSize);
  const trackedPurchase = canCount && !!buying?.stockCount;

  const toggleLow = async (item: SupplyItem) => {
    const nowLow = !item.lowSince;
    if (!await save(latest => reportSupplyLow(latest, item, nowLow, actorName))) return;
    showToast(nowLow ? `${item.name} reported low` : `${item.name} cleared`, 'success');
  };

  const confirmPurchase = async () => {
    if (!buying) return;
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      showToast('Enter what it cost', 'error');
      return;
    }
    if (trackedPurchase && !validPack) {
      showToast('Enter the number of packs and how many are in each pack.', 'error');
      return;
    }
    if (laundry && expensePurchaseNote(buying.name, quantity, trackedPurchase ? 'packs' : unit) === null) {
      showToast('Enter a positive quantity and a unit, or leave the quantity blank.', 'error');
      return;
    }
    if (!await save(latest => markSupplyPurchased(latest, {
      supply: buying, amount: value,
      ...(laundry ? { quantity, unit: trackedPurchase ? 'packs' : unit } : {}),
      ...(trackedPurchase ? { pack: { supplyId: buying.id, packs: packQuantity, unitsPerPack: packSize } } : {}),
    }))) return;
    showToast(`₦${value.toLocaleString()} recorded for ${buying.name}`, 'success');
    setBuying(null);
    setAmount('');
  };

  const confirmCount = async () => {
    if (!counting) return;
    const [amountOnHand, threshold, readyQuantity] = [count, lowAt, perOrder].map(Number);
    if (!count.trim() || ![amountOnHand, threshold, readyQuantity].every(stockUnits)) {
      showToast('Enter whole numbers of zero or more.', 'error');
      return;
    }
    if (!await save(latest => ({
      ...latest,
      supplies: saveSupplyStockSettings(supplyList(latest), counting.id, {
        stockCount: { quantity: amountOnHand, unit: countUnit.trim() || 'units', at: new Date().toISOString() },
        lowStockAt: lowAt.trim() ? threshold : undefined,
        bagsPerReadyOrder: readyQuantity || undefined,
      }),
    }))) return;
    setCounting(null);
  };

  const addSupply = async () => {
    const name = newName.trim();
    if (!name) return;
    const next: SupplyItem = { id: supplyId(), name, unit: newUnit.trim() || undefined };
    // supplyList seeds a starting list that was never saved; saving the shop's
    // own item has to keep those, or adding one silently drops the rest.
    if (supplies.some(item => expenseItemKey(item.name) === expenseItemKey(name))) {
      showToast('This supply is already on the list.', 'error');
      return;
    }
    if (!await save(latest => {
      const items = supplyList(latest);
      if (items.some(item => expenseItemKey(item.name) === expenseItemKey(name))) return latest;
      return { ...latest, supplies: [...items, next] };
    })) return;
    setNewName('');
    setNewUnit('');
    setAdding(false);
  };

  return (
    <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-background/80 backdrop-blur-sm" onClick={onClose}>
      <div
        className="w-full sm:max-w-md max-h-[85vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-card border border-border p-5 space-y-4"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-display font-black text-lg flex items-center gap-2">
              <Droplets className="w-4 h-4 text-primary" /> Supplies
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {lowCount > 0
                ? `${lowCount} ${lowCount === 1 ? 'item is' : 'items are'} low.`
                : 'Tap anything you have run out of.'}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="w-8 h-8 rounded-xl bg-surface-2 flex items-center justify-center shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>

        {canSeeMoney && spend > 0 && (
          <div className="rounded-xl border border-border bg-surface-2 p-3">
            <p className="text-[10px] uppercase font-black text-muted-foreground">Spent on supplies · 30 days</p>
            <p className="font-display font-black text-xl mt-1">₦{spend.toLocaleString()}</p>
          </div>
        )}

        <div className="space-y-2">
          {supplies.map(item => {
            const stock = canCount ? balances.get(item.id) : undefined;
            return (
              <div
                key={item.id}
                className={`rounded-xl border p-3 flex flex-wrap items-center justify-between gap-3 ${
                  (item.lowSince || stock?.low) ? 'border-amber-500/40 bg-amber-500/5' : 'border-border bg-surface-2'
                }`}
              >
                <div className="min-w-0">
                  <p className="font-display font-bold text-sm truncate">
                    {item.name}
                    {item.unit ? <span className="text-muted-foreground font-normal"> · {item.unit}</span> : null}
                  </p>
                  {stock?.balance != null && (
                    <>
                      <p className="font-bold text-sm mt-1">{stock.balance.toLocaleString()} {item.stockCount?.unit || item.unit || 'units'} on hand</p>
                      <p className="text-xs text-muted-foreground">{item.stockCount?.quantity} counted + {stock.bought} bought − {stock.used} used</p>
                      {item.lowStockAt !== undefined && <p className={stock.low ? 'text-xs font-bold text-amber-500' : 'text-xs text-muted-foreground'}>{stock.low ? 'Low stock · ' : ''}Alert at {item.lowStockAt}</p>}
                      {item.bagsPerReadyOrder ? <p className="text-xs text-muted-foreground">{item.bagsPerReadyOrder} per ready order</p> : null}
                    </>
                  )}
                  {item.lowSince && (
                    <p className="text-[10px] text-amber-500 font-bold mt-0.5">
                      Run out {sinceLabel(item.lowSince)}
                      {item.lowReportedBy ? ` · ${item.lowReportedBy}` : ''}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => toggleLow(item)}
                    disabled={saving}
                    className={`h-9 px-3 rounded-xl text-xs font-display font-black border ${
                      item.lowSince
                        ? 'border-border bg-surface-3 text-muted-foreground'
                        : 'border-amber-500/40 bg-amber-500/10 text-amber-500'
                    }`}
                  >
                    {item.lowSince ? 'Got it' : 'Run out'}
                  </button>
                  {canSeeMoney && (
                    <button
                      type="button"
                      onClick={() => {
                        const previous = laundry ? previousExpenseItems(store).find(entry => expenseItemKey(entry.name) === expenseItemKey(item.name)) : undefined;
                        setBuying(item);
                        setAmount('');
                        const lastPack = (store.expenses || []).find(entry => entry.supplyPurchase?.supplyId === item.id)?.supplyPurchase;
                        const previousQuantity = !item.stockCount || /^packs?$/i.test(previous?.unit || '') ? previous?.quantity : undefined;
                        setQuantity(lastPack ? String(lastPack.packs) : previousQuantity === undefined ? '' : String(previousQuantity));
                        setUnitsPerPack(lastPack ? String(lastPack.unitsPerPack) : '');
                        setUnit(previous?.unit || item.unit || '');
                      }}
                      className="h-9 px-3 rounded-xl bg-primary text-primary-foreground text-xs font-display font-black"
                    >
                      Bought
                    </button>
                  )}
                </div>
                {canCount && (
                  <button type="button" disabled={saving} onClick={() => {
                    setCounting(item);
                    setCount('');
                    setCountUnit(item.stockCount?.unit || (item.name.toLowerCase() === 'nylon bags' ? 'bags' : item.unit || ''));
                    setLowAt(item.lowStockAt === undefined ? '' : String(item.lowStockAt));
                    setPerOrder(item.bagsPerReadyOrder ? String(item.bagsPerReadyOrder) : '');
                  }} className="w-full h-9 rounded-xl border border-border text-xs font-bold">
                    Count stock<span className="sr-only"> for {item.name}</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {adding ? (
          <div className="rounded-xl border border-border bg-surface-2 p-3 space-y-2">
            <input
              value={newName}
              onChange={event => setNewName(event.target.value)}
              placeholder="What is it called?"
              className="w-full h-10 px-3 rounded-xl bg-card border border-border text-sm"
            />
            <input
              value={newUnit}
              onChange={event => setNewUnit(event.target.value)}
              placeholder="Measured in — bag, litre, keg (optional)"
              className="w-full h-10 px-3 rounded-xl bg-card border border-border text-sm"
            />
            <div className="flex gap-2">
              <button onClick={addSupply} className="flex-1 h-10 rounded-xl bg-primary text-primary-foreground font-display font-black text-xs">Add</button>
              <button onClick={() => setAdding(false)} className="flex-1 h-10 rounded-xl bg-surface-3 border border-border font-display font-bold text-xs">Cancel</button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => setAdding(true)}
            className="w-full h-10 rounded-xl border border-dashed border-border text-muted-foreground text-xs font-display font-bold flex items-center justify-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" /> Something else you buy
          </button>
        )}

        {counting && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/90 p-4" onClick={event => event.stopPropagation()}>
            <div role="dialog" aria-label={'Count stock for ' + counting.name} className="w-full sm:max-w-xs rounded-2xl bg-card border border-border p-5 space-y-3">
              <h4 className="font-display font-black">Count stock</h4>
              <p className="text-sm text-muted-foreground">{counting.name}</p>
              <label className="block text-sm">Physical count<input autoFocus value={count} onChange={event => setCount(event.target.value)} inputMode="numeric" className="block w-full rounded-lg border border-border bg-surface-2 p-2" /></label>
              <label className="block text-sm">Count in<input value={countUnit} onChange={event => setCountUnit(event.target.value)} placeholder="e.g. bags" maxLength={35} className="block w-full rounded-lg border border-border bg-surface-2 p-2" /></label>
              <label className="block text-sm">Low-stock alert at<input value={lowAt} onChange={event => setLowAt(event.target.value)} inputMode="numeric" placeholder="Optional" className="block w-full rounded-lg border border-border bg-surface-2 p-2" /></label>
              <label className="block text-sm">Use per ready order<input value={perOrder} onChange={event => setPerOrder(event.target.value)} inputMode="numeric" placeholder="0 = off" className="block w-full rounded-lg border border-border bg-surface-2 p-2" /></label>
              <div className="flex gap-2">
                <button disabled={saving} onClick={confirmCount} className="flex-1 h-10 rounded-xl bg-primary text-primary-foreground font-bold text-sm">Save count</button>
                <button disabled={saving} onClick={() => setCounting(null)} className="flex-1 h-10 rounded-xl border border-border font-bold text-sm">Cancel</button>
              </div>
            </div>
          </div>
        )}

        {buying && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/90 p-4" onClick={event => { event.stopPropagation(); if (!saving) setBuying(null); }}>
            <div role="dialog" aria-label="Supply purchase" className="w-full sm:max-w-xs rounded-2xl bg-card border border-border p-5 space-y-3" onClick={event => event.stopPropagation()}>
              <h4 className="font-display font-black text-base">{trackedPurchase ? 'Record purchase' : buying.name}</h4>
              {trackedPurchase && <p className="text-sm text-muted-foreground">{buying.name}</p>}
              <p className="text-xs text-muted-foreground leading-relaxed">
                What did it cost? This goes into your expenses, so it comes off profit the way rent does.
              </p>
              <input
                value={amount}
                onChange={event => setAmount(event.target.value.replace(/[^0-9.]/g, ''))}
                inputMode="decimal"
                autoFocus
                placeholder="0"
                aria-label="Cost"
                className="w-full h-12 px-3 rounded-xl bg-surface-2 border border-border text-lg font-display font-black"
              />
              {laundry && <div className="grid grid-cols-2 gap-2">
                <label className="text-xs text-muted-foreground">{trackedPurchase ? 'Packs bought' : 'Quantity'}<input value={quantity} onChange={event => setQuantity(event.target.value)} inputMode={trackedPurchase ? 'numeric' : 'decimal'} placeholder="Optional" className="block w-full rounded-lg border border-border bg-surface-2 p-2" /></label>
                {trackedPurchase ? (
                  <label className="text-xs text-muted-foreground">Units per pack<input value={unitsPerPack} onChange={event => setUnitsPerPack(event.target.value)} inputMode="numeric" className="block w-full rounded-lg border border-border bg-surface-2 p-2" /></label>
                ) : (
                  <label className="text-xs text-muted-foreground">Unit<input value={unit} onChange={event => setUnit(event.target.value)} placeholder="e.g. packets" maxLength={35} className="block w-full rounded-lg border border-border bg-surface-2 p-2" /></label>
                )}
              </div>}
              {trackedPurchase && validPack && <p className="text-sm font-bold">{(packQuantity * packSize).toLocaleString()} {buying.stockCount?.unit || buying.unit || 'units'} will be added</p>}
              <div className="flex gap-2">
                <button disabled={saving} onClick={confirmPurchase} className="flex-1 h-10 rounded-xl bg-primary text-primary-foreground font-display font-black text-xs">{trackedPurchase ? 'Record purchase' : 'Record it'}</button>
                <button disabled={saving} onClick={() => setBuying(null)} className="flex-1 h-10 rounded-xl bg-surface-2 border border-border font-display font-bold text-xs">Cancel</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
