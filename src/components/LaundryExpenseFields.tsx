import { useState } from 'react';
import { expenseItemKey, type PreviousExpenseItem } from '@/lib/expense-purchases';

export default function LaundryExpenseFields({ history, name, quantity, unit, onName, onQuantity, onUnit, onPick, inputClass, placeholder, consumable }: {
  history: PreviousExpenseItem[];
  name: string;
  quantity: string;
  unit: string;
  onName: (value: string) => void;
  onQuantity: (value: string) => void;
  onUnit: (value: string) => void;
  onPick: (item: PreviousExpenseItem) => void;
  inputClass: string;
  placeholder: string;
  consumable: boolean;
}) {
  const query = expenseItemKey(name);
  const matches = history.filter(item => expenseItemKey(item.name).includes(query));
  const [showHistory, setShowHistory] = useState(true);
  return (
    <div className="space-y-2">
      <label className="block">
        <span className="text-[11px] font-semibold text-muted-foreground">What did you buy or pay for?</span>
        <input value={name} maxLength={120} onChange={event => { onName(event.target.value); setShowHistory(true); }} placeholder={placeholder} className={inputClass} />
      </label>
      {showHistory && matches.length > 0 && (
        <div className="space-y-1" aria-label="Items from this shop">
          <p className="text-xs text-muted-foreground">From this shop</p>
          <div className="flex flex-wrap gap-1.5">
            {matches.slice(0, 6).map(item => (
              <button type="button" key={expenseItemKey(item.name)} onClick={() => { onPick(item); setShowHistory(false); }} className="min-h-9 rounded-lg border border-border bg-surface-2 px-2 text-left text-xs font-semibold">
                {item.name}{item.quantity ? ` · Last bought ${item.quantity} ${item.unit}` : ''}
              </button>
            ))}
          </div>
        </div>
      )}
      {consumable && (
        <div className="grid grid-cols-[1fr_1.5fr] gap-2">
          <label><span className="text-xs text-muted-foreground">Quantity</span><input type="number" inputMode="decimal" step="any" min="0" value={quantity} onChange={event => onQuantity(event.target.value)} placeholder="Optional" className={inputClass} /></label>
          <label><span className="text-xs text-muted-foreground">Unit</span><input maxLength={35} value={unit} onChange={event => onUnit(event.target.value)} placeholder="e.g. packets, rolls, pieces" className={inputClass} /></label>
        </div>
      )}
    </div>
  );
}
