import type { Expense, StoreData } from '@/types/store';
import { isStockPurchase } from '@/lib/store-data';
import { monthlyRent } from '@/lib/rent';
import { isSalaried } from '@/lib/payday';
import { shopLaundryRecords } from '@/lib/shop-laundry';
import { startOfMonth } from '@/lib/revenue-window';
import { readyIroning } from '@/lib/ready-ironing';

export function monthlySpending(store: StoreData, now = Date.now()) {
  const from = startOfMonth(now);
  const tomorrow = new Date(now);
  tomorrow.setHours(24, 0, 0, 0);
  const inMonth = (date: string) => {
    const at = Date.parse(date);
    return at >= from && at < tomorrow.getTime();
  };
  const categories = new Map<string, { label: string; amount: number; entries: Expense[] }>();
  for (const expense of store.expenses || []) {
    const amount = Number(expense.amount);
    if (!inMonth(expense.date) || isStockPurchase(expense) || !Number.isFinite(amount) || amount <= 0) continue;
    const label = expense.category === 'Rent' || (/\brent\b/i.test(expense.note || '') && expense.category !== 'Salaries')
      ? 'Rent' : expense.category || 'Other';
    const row = categories.get(label) || { label, amount: 0, entries: [] };
    row.amount += amount;
    row.entries.push(expense);
    categories.set(label, row);
  }

  const round = (value: number) => Math.round(value * 100) / 100;
  const rows = [...categories.values()].sort((a, b) => b.amount - a.amount);
  for (const row of rows) row.entries.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));

  const workers = [...(store.staffMembers || []), ...(store.pastStaff || [])];
  const bundles = store.accessCode ? shopLaundryRecords(store.accessCode) : [];
  const expected: { label: string; amount: number; detail: string }[] = [];
  for (const [label, planned, detail] of [
    ['Rent', monthlyRent(store.profile?.rent), 'Monthly share of the rent in your shop profile, less rent recorded this month. This is a planning estimate.'],
    ['Salaries', (store.staffMembers || []).filter(isSalaried).reduce((sum, worker) => sum + (Number(worker.monthlySalary) || 0), 0), 'Monthly wages in Staff Accounts, less salary payments recorded this month.'],
  ] as const) {
    const amount = round(Math.max(0, planned - (categories.get(label)?.amount || 0)));
    if (amount > 0) expected.push({ label, amount, detail });
  }
  for (const worker of workers) {
    const payments = (store.workerPayments || []).filter(payment => payment.workerId === worker.id);
    const linked = new Set(payments.flatMap(payment => payment.pieceWorkIds || []));
    let allocated = payments.filter(payment => !payment.pieceWorkIds?.length).reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
    let due = 0;
    const approved = (store.pieceWork || []).filter(entry => entry.workerId === worker.id && entry.approved && !linked.has(entry.id))
      .sort((a, b) => Date.parse(a.approvedAt || a.at) - Date.parse(b.approvedAt || b.at));
    for (const entry of approved) {
      const value = Number(entry.amount) || 0;
      const covered = Math.min(allocated, value);
      allocated = round(allocated - covered);
      if (inMonth(entry.readyAt || entry.at)) due += value - covered;
    }
    const ironing = readyIroning(store, worker, bundles, from, now + 1).rows.filter(row => row.status === 'owed');
    due = round(due + ironing.reduce((sum, row) => sum + row.amount, 0));
    if (due > 0) expected.push({
      label: `Piece work · ${worker.name}`,
      amount: due,
      detail: [ironing.map(row => `${row.entry.tagCode} · ${row.entry.quantity} × ${row.entry.garmentType}`).join(', '),
        approved.some(entry => inMonth(entry.readyAt || entry.at)) ? 'Includes any unpaid approved claims for this month.' : ''].filter(Boolean).join('. '),
    });
  }

  return {
    from, to: now,
    paid: round(rows.reduce((sum, row) => sum + row.amount, 0)),
    expectedTotal: round(expected.reduce((sum, row) => sum + row.amount, 0)),
    rows, expected,
  };
}
