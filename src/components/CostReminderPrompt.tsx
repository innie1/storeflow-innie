import { useMemo, useState } from 'react';
import { Bell } from 'lucide-react';
import type { StoreData } from '@/types/store';
import { answerCostReminder, costRemindersDue, daysAway, dayName } from '@/lib/cost-plan';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { paydaysDue } from '@/lib/payday';
import ScrollLock from '@/components/ScrollLock';

const naira = (value: number) => `₦${Math.round(value).toLocaleString()}`;
const tens = (value: number) => `₦${(Math.round(value / 10) * 10).toLocaleString()}`;

/**
 * Two days before a cost comes round - soap about to run out, the light bill,
 * the rent - the owner is told when opening the app, so the money is ready.
 * One at a time, soonest first. "Got it" stops it for this round; "Remind me
 * tomorrow" asks again tomorrow. Tapping outside only puts it away for now.
 */
export default function CostReminderPrompt({ store }: { store: StoreData }) {
  const version = useShopLaundryVersion();
  const [put, setPut] = useState<Set<string>>(() => new Set());
  const [answered, setAnswered] = useState(0);
  const due = useMemo(
    () => costRemindersDue(store).filter(line => !put.has(line.cycle)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, put, answered, version],
  );
  const line = due[0];
  // One question at a time: the payday question goes first.
  if (!line || line.nextDue === null || paydaysDue(store).length > 0) return null;

  const accessCode = String(store.accessCode || '');
  const away = daysAway(line.nextDue);
  const when = away <= 0 ? 'Due today' : away === 1 ? 'Coming tomorrow' : `Coming in ${away} days`;
  const answer = (choice: 'seen' | 'later') => {
    answerCostReminder(accessCode, line.cycle, choice);
    setAnswered(count => count + 1);
  };
  const close = () => setPut(previous => new Set(previous).add(line.cycle));
  const headline = line.kind === 'supply'
    ? `${line.label} will likely ${away <= 0 ? 'run out today' : `run out ${dayName(line.nextDue)}`}`
    : `${line.label} is due ${dayName(line.nextDue)}`;
  const usual = line.kind === 'supply'
    ? `You usually buy ${line.label.toLowerCase()} for about ${line.howOften.replace(/^(₦[\d,]+) about/, '$1,')}.`
    : `${line.howOften}.`;

  return (
    <div className="fixed inset-0 z-[69] flex items-end sm:items-center justify-center p-3 bg-background/85 backdrop-blur-sm" onClick={close}>
      <ScrollLock />
      <div
        role="dialog"
        aria-label={headline}
        data-cost-reminder
        className="w-full max-w-sm rounded-3xl bg-card border border-border p-5 space-y-4 shadow-2xl animate-slide-up"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-display font-bold text-warning uppercase tracking-wider">
            <Bell className="w-4 h-4" /> {when}
          </span>
          {due.length > 1 && <span className="text-[11px] text-muted-foreground">{due.length} coming up</span>}
        </div>

        <div className="space-y-1">
          <h3 className="font-display font-black text-lg leading-snug">{headline}</h3>
          <p className="text-xs text-muted-foreground leading-relaxed">{usual} Keep {naira(line.amount)} ready.</p>
          {line.moved && <p className="text-xs text-success leading-relaxed">{line.moved}</p>}
        </div>

        {line.readyByNow !== null && (
          <div className="rounded-2xl bg-surface-2 border border-border p-3 text-xs leading-relaxed">
            If you kept {tens(line.perDay)} a day aside, you would have <b className="text-foreground">{naira(line.readyByNow)}</b> of {naira(line.amount)} ready.
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => answer('seen')}
            className="h-11 rounded-xl bg-primary text-primary-foreground font-display font-bold text-sm active:scale-95 transition"
          >
            Got it
          </button>
          <button
            type="button"
            onClick={() => answer('later')}
            className="h-11 rounded-xl bg-surface-2 border border-border font-display font-semibold text-sm active:scale-95 transition"
          >
            Remind me tomorrow
          </button>
        </div>
      </div>
    </div>
  );
}
