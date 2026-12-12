import { useState } from 'react';
import { nextSavingsDate, totalSavings } from '@/lib/savings-book';
import { SavingsGoal } from '@/types/store';
import {
  getSavingsGoals, getAvailableBalance, recordSavingsEntry, sumOperatingExpenses,
  addSavingsGoal,
  updateSavingsGoalById,
  deleteSavingsGoalById,
} from '@/lib/store-data';
import { showToast } from '@/components/Toast';
import { card, SubPage } from '../ui';
import SavingsModal from '../SavingsModal';
import type { SettingsState } from '../useSettings';

export default function SavingsView({ s }: { s: SettingsState }) {
  const {
    store, onUpdate, setView, showSavingsModal, setShowSavingsModal, editingGoalId,
    setEditingGoalId, deleteConfirmGoalId, setDeleteConfirmGoalId, mgr,
  } = s;
  const goals = getSavingsGoals(store);
  const editingGoal = goals.find(g => g.id === editingGoalId);
  const [history, setHistory] = useState(false);
  const [manage, setManage] = useState(false);
  const [entry, setEntry] = useState<{id: string; release: boolean} | null>(null);
  const [amount, setAmount] = useState('');
  const available = Math.max(0, getAvailableBalance(store));
  const money = (n: number) => '₦' + n.toLocaleString();
  function suggested(g: SavingsGoal) {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    if (g.frequency === 'monthly') start.setDate(1);
    if (g.frequency === 'weekly') start.setDate(start.getDate() - (start.getDay() + 6) % 7);
    const now = Date.now();
    const within = (d: string) => Date.parse(d) >= +start && Date.parse(d) <= now;
    const base = store.sales.filter(s => within(s.date)).reduce((n,s) => n + (g.source === 'profit' ? s.profit : s.total), 0)
      - (g.source === 'profit' ? sumOperatingExpenses(store, within) : 0);
    const proposed = g.autoSaveAmount || base * g.percentage / 100;
    const logged = (g.entries || []).filter(e => e.amount > 0 && within(e.at)).reduce((n,e) => n + e.amount, 0);
    return Math.max(0, Math.min(available, g.amount > 0 ? g.amount - g.saved : Infinity, Math.round((proposed - logged) * 100) / 100));
  }
  const action = 'rounded-lg border border-border px-3 py-2 text-xs font-bold';
  return (
    <SubPage title="Savings" onBack={() => setView('home')}>
      <div className={card + ' p-4 space-y-2'}><p>Available to save <b>{money(available)}</b></p><p>Saved across plans <b>{money(totalSavings(store))}</b></p></div>
      {goals.filter(g => !g.archivedAt || manage).map(g => <section key={g.id} className={card + ' p-4 space-y-2'}>
        <h3 className="flex justify-between font-bold">{g.label || 'Savings goal'} <span>{money(g.saved)}</span></h3>
        <p className="text-xs">{g.archivedAt ? 'Archived' : g.autoSaveEnabled
          ? (g.autoSaveAmount ? money(g.autoSaveAmount) : g.percentage + '% of ' + g.source) + ' · ' + g.frequency + ' · Next ' + nextSavingsDate(g).toLocaleDateString()
          : 'Manual · Suggested ' + money(suggested(g))}</p>
        {g.amount > 0 && <p className="text-xs">Goal {money(g.amount)} · {Math.round(g.saved / g.amount * 100)}%</p>}
        {g.bankName && <p className="text-xs">{g.bankName}</p>}
        {g.lastSkippedAt && <p className="text-xs">Available funds limited the deposit on {new Date(g.lastSkippedAt).toLocaleDateString()}.</p>}
        {!g.archivedAt && !g.autoSaveEnabled && <button className={action + ' bg-primary text-primary-foreground'} onClick={() => {setEntry({id:g.id!, release:false});setAmount(String(suggested(g) || ''));}}>Record deposit</button>}
        {manage && <div className="flex gap-2">{!g.archivedAt && <><button className={action} onClick={() => {setEditingGoalId(g.id!);setShowSavingsModal(true);}}>Edit</button>
          <button className={action} onClick={() => setDeleteConfirmGoalId(g.id!)}>Archive</button></>}
          {g.saved > 0 && <button className={action} onClick={() => {setEntry({id:g.id!,release:true});setAmount('');}}>Return to business</button>}</div>}
        {deleteConfirmGoalId === g.id && <p>Archive this plan and keep its savings? <button className={action} onClick={() => {onUpdate(deleteSavingsGoalById(store,g.id!));setDeleteConfirmGoalId(null);}}>Archive plan</button> <button onClick={() => setDeleteConfirmGoalId(null)}>Cancel</button></p>}
        {entry?.id === g.id && entry && <form onSubmit={e => {e.preventDefault();try {onUpdate(recordSavingsEntry(store,entry.id,Number(amount),entry.release));setEntry(null);} catch(err){showToast(String((err as Error).message));}}}>
          <label>Amount (₦)<input required type="number" step="0.01" min="0.01" className={action} value={amount} onChange={e => setAmount(e.target.value)} /></label>
          <button className={action}>Confirm {entry.release ? 'return' : 'deposit'}</button> <button type="button" onClick={() => setEntry(null)}>Cancel</button></form>}
      </section>)}
      <div className="flex gap-2"><button className={action} onClick={() => setHistory(!history)}>History</button><button className={action} onClick={() => setManage(!manage)}>Manage plans</button></div>
      {history && <section className={card + ' p-4 space-y-2'}><h3>History</h3>{goals.map(g => <div key={g.id}><b>{g.label || 'Savings goal'}</b>
        <p>Opening balance · {money(g.openingSaved ?? g.saved)}</p>
        {[...(g.entries || [])].reverse().map(e => <p key={e.id}>{new Date(e.at).toLocaleDateString()} · {e.kind} · {money(e.amount)}</p>)}</div>)}</section>}
      <button
        onClick={() => { setEditingGoalId(null); setShowSavingsModal(true); }}
        className="w-full p-3 rounded-xl bg-primary/10 text-primary border border-primary/30 font-display font-bold"
      >
        + Add Savings Plan
      </button>

      {showSavingsModal && (
        <SavingsModal
          initial={editingGoal || { amount: 0, label: '', source: 'profit', percentage: 10, saved: 0, frequency: 'weekly' } as SavingsGoal}
          onClose={() => { setShowSavingsModal(false); setEditingGoalId(null); }}
          onSave={(g) => {
            if (editingGoalId) {
              onUpdate(updateSavingsGoalById(store, editingGoalId, g));
              showToast('Savings plan updated');
            } else {
              const { id, ...rest } = g;
              onUpdate(addSavingsGoal(store, rest));
              showToast('Savings plan created');
            }
            setShowSavingsModal(false);
            setEditingGoalId(null);
          }}
          animate={mgr.mascotAnimations}
          store={store}
        />
      )}
    </SubPage>
  );
}
