import { enterExpenses, logExpense } from '../expense-log';
import { StoreData, Expense } from '@/types/store';
import { generateId } from './ids';
import { outsideMoneyFor, returnExpenseMoney, takeExpenseMoney } from './money';
import { saveStore } from './load-save';
import { pushTrash } from './trash';

export function addExpense(store: StoreData, expense: Omit<Expense, 'id' | 'source'>, actorName?: string, actorRole?: string, logAction?: string, options?: { deferSave?: boolean; expenseId?: string }): StoreData {
  const { balances, takenFrom, uncovered } = takeExpenseMoney(store, expense.paidFrom, expense.amount);
  const newExpense: Expense = {
    ...expense,
    id: options?.expenseId ?? generateId(),
    source: 'manual',
    takenFrom,
  };

  const updated = enterExpenses(
    { ...store, ...balances, ...(uncovered > 0 ? { balanceAdjustments: [...(store.balanceAdjustments || []), outsideMoneyFor(newExpense.id, expense.paidFrom, uncovered, actorName)] } : {}) },
    [newExpense],
    {
      ...(actorName ? { actor: { name: actorName, role: actorRole || 'owner' } } : {}),
      ...(logAction ? { action: () => logAction } : {}),
    },
  );
  if (!options?.deferSave) saveStore(updated);
  return updated;
}

export function deleteExpense(store: StoreData, id: string): StoreData {
  const expense = (store.expenses || []).find(e => e.id === id);
  if (!expense) return store;

  // Back to where it came from, and only what it took.
  const updated = logExpense({
    ...store,
    expenses: (store.expenses || []).filter(e => e.id !== id),
    ...returnExpenseMoney(store, expense),
    balanceAdjustments: (store.balanceAdjustments || []).filter(a => a.id !== `outside-${id}`),
    trash: pushTrash(store, 'expense', expense),
  }, 'Deleted', expense);
  saveStore(updated);
  return updated;
}

/**
 * Book a loss against profit: stock that went missing or spoilt, or a debt
 * written off. It is a cost - the month really is worse - but no money left
 * the drawer, so no balance moves and deleting it gives nothing back.
 */
export function recordLoss(store: StoreData, amount: number, reason: string, actorName?: string): StoreData {
  const value = Math.round((Number(amount) || 0) * 100) / 100;
  if (!(value > 0)) return store;
  const loss: Expense = { id: generateId(), date: new Date().toISOString(), amount: value, category: 'Losses', note: reason, source: 'manual', takenFrom: {} };
  return enterExpenses(store, [loss], actorName ? { actor: { name: actorName, role: 'owner' } } : {});
}
