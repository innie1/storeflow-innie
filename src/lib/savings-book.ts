import type { SavingsGoal, StoreData } from '@/types/store';

export function savingsPlans(store: StoreData): SavingsGoal[] {
  return store.savingsGoals ?? (store.savingsGoal && (store.savingsGoal.amount > 0 || store.savingsGoal.saved > 0 || store.savingsGoal.autoSaveEnabled)
    ? [{ ...store.savingsGoal, id: store.savingsGoal.id || 'legacy' }] : []);
}

export function totalSavings(store: StoreData) {
  return savingsPlans(store).reduce((sum, goal) => sum + (Number(goal.saved) || 0), 0);
}

type Entry = NonNullable<SavingsGoal['entries']>[number];

export function postSavings(goal: SavingsGoal, entry: Entry): SavingsGoal {
  const entries = goal.entries || [];
  if (entries.some(row => row.id === entry.id)) return goal;
  return { ...goal, openingSaved: goal.openingSaved ?? goal.saved, entries: [...entries, entry],
    saved: Math.round((goal.saved + entry.amount) * 100) / 100 };
}

export function mergeSavingsPlans(local: StoreData, backup: StoreData) {
  const plans = new Map(savingsPlans(local).map(goal => [goal.id, goal]));
  for (const other of savingsPlans(backup)) {
    let goal = plans.get(other.id);
    if (!goal) { plans.set(other.id, other); continue; }
    if (goal.openingSaved === undefined && other.openingSaved !== undefined && goal.saved === other.saved)
      goal = { ...goal, openingSaved: other.openingSaved, entries: other.entries };
    for (const entry of other.entries || []) goal = postSavings(goal, entry);
    const archivedAt = goal.archivedAt || other.archivedAt;
    plans.set(goal.id, { ...goal, archivedAt, autoSaveEnabled: !archivedAt && goal.autoSaveEnabled,
      lastDeductionTime: [goal.lastDeductionTime, other.lastDeductionTime].filter(Boolean).sort().pop() });
  }
  const goals = [...plans.values()];
  return { savingsGoals: goals, savingsGoal: goals.find(goal => !goal.archivedAt) };
}

export function nextSavingsDate(goal: SavingsGoal, after = new Date()): Date {
  const next = new Date(after);
  const [hours, minutes] = (goal.timeOfDay || '00:00').split(':').map(Number);
  next.setHours(hours, minutes, 0, 0);
  if (next <= after) next.setDate(next.getDate() + 1);
  const weekday = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].indexOf(goal.dayOfWeek || 'Monday');
  while (goal.frequency === 'weekly' && next.getDay() !== Math.max(0, weekday)
    || goal.frequency === 'monthly' && next.getDate() !== Math.min(Math.max(1, goal.dayOfMonth || 1), new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate())) {
    next.setDate(next.getDate() + 1);
  }
  return next;
}
