import { useMemo, useState, type ReactNode } from 'react';
import { Banknote, Bell, CalendarCheck, HandCoins, Landmark } from 'lucide-react';
import type { ExpensePaidFrom, StoreData } from '@/types/store';
import {
  answerCostReminder, closeCostAsk, costRemindersDue, daysAway, dayName, notPaidYet, paydaySetLater,
  paydaysToSet, payByDue, recordCostPaid, unpaidAsks, type CostLine, type UnpaidAsk,
} from '@/lib/cost-plan';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { paydaysDue, payDayInWords } from '@/lib/payday';
import { updateStaffMember } from '@/lib/store-data';
import { showToast } from '@/components/Toast';
import ScrollLock from '@/components/ScrollLock';

const naira = (value: number) => `₦${Math.round(value).toLocaleString()}`;
const tens = (value: number) => `₦${(Math.round(value / 10) * 10).toLocaleString()}`;
const DAYS = Array.from({ length: 31 }, (_, index) => index + 1);
const firstName = (name: string) => String(name || '').trim().split(/\s+/)[0] || 'staff';

/**
 * The owner's reminders about money going out, one at a time:
 *
 * 1. Someone on a salary with no pay day: "When do you pay Bisi?" Pick the
 *    day and cash or transfer once, and every reminder after knows the date.
 * 2. Something due today, or answered "Not yet" before: "Have you paid?"
 *    "Yes, paid" saves the expense; "Not yet" asks again tomorrow, for a week.
 * 3. A customer's pay-by day from Money owed: who should pay, and how much.
 * 4. One or two days before: what is coming and what to keep ready.
 *
 * A salary on its pay day is left to the payday question, which goes first.
 * Tapping outside only puts it away for now.
 */
export default function CostReminderPrompt({ store, onUpdate }: { store: StoreData; onUpdate: (store: StoreData) => void }) {
  const version = useShopLaundryVersion();
  const [put, setPut] = useState<Set<string>>(() => new Set());
  const [answered, setAnswered] = useState(0);
  const refresh = () => setAnswered(count => count + 1);

  const toSet = useMemo(
    () => paydaysToSet(store).filter(member => !put.has(`payday:${member.id}`)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, put, answered],
  );
  const asks = useMemo(
    () => unpaidAsks(store).filter(ask => !put.has(ask.cycle)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, put, answered],
  );
  const due = useMemo(
    () => costRemindersDue(store).filter(line => !put.has(line.cycle) && !asks.some(ask => ask.cycle === line.cycle)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, put, answered, version, asks],
  );

  // One question at a time: the payday question goes first.
  if (paydaysDue(store).length > 0) return null;
  const putAway = (key: string) => setPut(previous => new Set(previous).add(key));

  if (toSet[0]) {
    const member = toSet[0];
    return (
      <Shell onClose={() => putAway(`payday:${member.id}`)} label={`When do you pay ${firstName(member.name)}?`}>
        <SetPayday
          key={member.id}
          name={firstName(member.name)}
          amount={Number(member.monthlySalary) || 0}
          more={toSet.length - 1}
          onLater={() => { paydaySetLater(store, member.id); refresh(); }}
          onSave={(payDay, payMethod) => {
            const next = updateStaffMember(store, member.id, { payDay, payMethod });
            onUpdate(next);
            showToast(`${firstName(member.name)} is paid on ${payDayInWords({ payDay })}`, 'success');
          }}
        />
      </Shell>
    );
  }

  const ask: UnpaidAsk | CostLine | undefined = asks[0] || due.find(line => line.nextDue !== null && daysAway(line.nextDue) <= 0);
  if (ask) {
    const dueAt = 'due' in ask ? ask.due : (ask.nextDue as number);
    const away = daysAway(dueAt);
    return (
      <Shell onClose={() => putAway(ask.cycle)} label={paidQuestion(ask)}>
        <HaveYouPaid
          key={ask.cycle}
          ask={ask}
          dueWords={away >= 0 ? 'Due today' : away === -1 ? 'Was due yesterday' : `Was due ${-away} days ago`}
          more={asks.length + due.length - 1}
          onPaid={(amount, paidFrom) => {
            const next = recordCostPaid(store, ask, { amount, paidFrom });
            onUpdate(next);
            showToast(`Saved: ${ask.label}, ${naira(amount)}`, 'success');
          }}
          onNotYet={() => { notPaidYet(store, ask); refresh(); showToast(`I'll ask about ${ask.label.toLowerCase()} again tomorrow`, 'info'); }}
          onSkip={() => { closeCostAsk(store, ask.cycle); refresh(); }}
        />
      </Shell>
    );
  }

  const accessCode = String(store.accessCode || '');
  const owed = payByDue(store).filter(item => !put.has(item.cycle))[0];
  if (owed) {
    const late = -daysAway(owed.payBy);
    return (
      <Shell onClose={() => putAway(owed.cycle)} label={`${owed.name} should pay ${naira(owed.balance)}`}>
        <span className="inline-flex items-center gap-1.5 text-xs font-display font-bold text-warning uppercase tracking-wider">
          <HandCoins className="w-4 h-4" /> {late <= 0 ? 'Pay-by day is today' : late === 1 ? 'Pay-by day was yesterday' : `Pay-by day was ${late} days ago`}
        </span>
        <div className="space-y-1">
          <h3 className="font-display font-black text-lg leading-snug">{owed.name} should pay {naira(owed.balance)}</h3>
          <p className="text-xs text-muted-foreground">From Money owed. Call or WhatsApp them from there, or record the payment when it comes.</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => { answerCostReminder(accessCode, owed.cycle, 'seen'); refresh(); }} className="h-11 rounded-xl bg-primary text-primary-foreground font-display font-bold text-sm active:scale-95 transition">
            Got it
          </button>
          <button type="button" onClick={() => { answerCostReminder(accessCode, owed.cycle, 'later'); refresh(); }} className="h-11 rounded-xl bg-surface-2 border border-border font-display font-semibold text-sm active:scale-95 transition">
            Remind me tomorrow
          </button>
        </div>
      </Shell>
    );
  }

  const line = due[0];
  if (!line || line.nextDue === null) return null;
  const away = daysAway(line.nextDue);
  const answer = (choice: 'seen' | 'later') => {
    answerCostReminder(accessCode, line.cycle, choice);
    refresh();
  };
  const member = line.kind === 'salary' ? (store.staffMembers || []).find(person => `salary:${person.id}` === line.key) : undefined;
  const how = member?.payMethod ? ` · by ${member.payMethod === 'bank' ? 'transfer' : 'cash'}` : '';
  const headline = line.kind === 'supply'
    ? `${line.label} will likely run out ${dayName(line.nextDue)}`
    : `${line.label} is due ${dayName(line.nextDue)}`;
  const usual = line.kind === 'supply'
    ? `You usually buy ${line.label.toLowerCase()} for about ${line.howOften.replace(/^(₦[\d,]+) about/, '$1,')}.`
    : `${line.howOften}${how}.`;

  return (
    <Shell onClose={() => putAway(line.cycle)} label={headline}>
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-display font-bold text-warning uppercase tracking-wider">
          <Bell className="w-4 h-4" /> {away === 1 ? 'Coming tomorrow' : `Coming in ${away} days`}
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
        <button type="button" onClick={() => answer('seen')} className="h-11 rounded-xl bg-primary text-primary-foreground font-display font-bold text-sm active:scale-95 transition">
          Got it
        </button>
        <button type="button" onClick={() => answer('later')} className="h-11 rounded-xl bg-surface-2 border border-border font-display font-semibold text-sm active:scale-95 transition">
          Remind me tomorrow
        </button>
      </div>
    </Shell>
  );
}

/** "Have you bought soap?", "Have you paid the rent?", "Have you paid Salary · Bisi?". */
export function paidQuestion(ask: Pick<UnpaidAsk, 'kind' | 'label'>): string {
  if (ask.kind === 'supply') return `Have you bought ${ask.label.toLowerCase()}?`;
  if (ask.kind === 'rent') return 'Have you paid the rent?';
  if (ask.kind === 'salary') return `Have you paid ${ask.label.replace(/^Salary · /, '')}'s salary?`;
  return `Have you paid the ${ask.label.toLowerCase()}?`;
}

function Shell({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-[69] flex items-end sm:items-center justify-center p-3 bg-background/85 backdrop-blur-sm" onClick={onClose}>
      <ScrollLock />
      <div
        role="dialog"
        aria-label={label}
        data-cost-reminder
        className="w-full max-w-sm rounded-3xl bg-card border border-border p-5 space-y-4 shadow-2xl animate-slide-up"
        onClick={event => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

export function MethodPick({ value, onChange }: { value: ExpensePaidFrom; onChange: (value: ExpensePaidFrom) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="How you pay">
      {([['cash', 'Cash', Banknote], ['bank', 'Transfer', Landmark]] as const).map(([id, word, Icon]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          onClick={() => onChange(id)}
          className={`h-10 rounded-xl text-sm font-display font-bold flex items-center justify-center gap-1.5 border transition ${value === id ? 'border-primary text-primary bg-primary/10' : 'border-border bg-surface-2'}`}
        >
          <Icon className="w-4 h-4" /> {word}
        </button>
      ))}
    </div>
  );
}

function SetPayday({ name, amount, more, onLater, onSave }: {
  name: string; amount: number; more: number;
  onLater: () => void; onSave: (payDay: number, payMethod: ExpensePaidFrom) => void;
}) {
  const [day, setDay] = useState('');
  const [method, setMethod] = useState<ExpensePaidFrom>('cash');
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-display font-bold text-primary uppercase tracking-wider">
          <CalendarCheck className="w-4 h-4" /> Salary
        </span>
        {more > 0 && <span className="text-[11px] text-muted-foreground">{more} more after this</span>}
      </div>
      <div className="space-y-1">
        <h3 className="font-display font-black text-lg leading-snug">When do you pay {name}?</h3>
        <p className="text-xs text-muted-foreground">Salary {naira(amount)} a month. Set it once and you are done.</p>
      </div>
      <label className="block space-y-1">
        <span className="text-[11px] text-muted-foreground">Pay day</span>
        <select
          value={day}
          onChange={event => setDay(event.target.value)}
          aria-label="Pay day"
          className="w-full h-11 px-3 rounded-xl bg-surface-2 border border-border text-sm"
        >
          <option value="">Pick the day</option>
          {DAYS.map(value => (
            <option key={value} value={String(value)}>
              {value === 31 ? 'The last day of the month' : `The ${payDayInWords({ payDay: value }).replace(/^the /, '').replace(/ of every month$/, '')} of the month`}
            </option>
          ))}
        </select>
      </label>
      <div className="space-y-1">
        <span className="text-[11px] text-muted-foreground">How you pay</span>
        <MethodPick value={method} onChange={setMethod} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={onLater} className="h-11 rounded-xl bg-surface-2 border border-border font-display font-semibold text-sm">Later</button>
        <button
          type="button"
          onClick={() => { if (!day) { showToast('Pick the pay day first', 'info'); return; } onSave(Number(day), method); }}
          className="h-11 rounded-xl bg-primary text-primary-foreground font-display font-bold text-sm active:scale-95 transition"
        >
          Save
        </button>
      </div>
      <p className="text-[10px] text-muted-foreground text-center">You can change it any time in Staff.</p>
    </>
  );
}

function HaveYouPaid({ ask, dueWords, more, onPaid, onNotYet, onSkip }: {
  ask: UnpaidAsk | CostLine; dueWords: string; more: number;
  onPaid: (amount: number, paidFrom: ExpensePaidFrom) => void; onNotYet: () => void; onSkip: () => void;
}) {
  const [amount, setAmount] = useState(String(Math.round(ask.amount)));
  const [method, setMethod] = useState<ExpensePaidFrom>('cash');
  const usual = 'howOften' in ask && ask.kind === 'supply'
    ? `You usually pay about ${ask.howOften.replace(/^(₦[\d,]+) about/, '$1,')}.`
    : `Usually ${naira(ask.amount)}.`;
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-display font-bold text-warning uppercase tracking-wider">
          <Bell className="w-4 h-4" /> {dueWords}
        </span>
        {more > 0 && <span className="text-[11px] text-muted-foreground">{more} more</span>}
      </div>
      <div className="space-y-1">
        <h3 className="font-display font-black text-lg leading-snug">{paidQuestion(ask)}</h3>
        <p className="text-xs text-muted-foreground">{usual}</p>
      </div>
      <label className="block rounded-2xl bg-surface-2 border border-border p-3 space-y-1">
        <span className="text-[11px] text-muted-foreground">What you paid (change it if different)</span>
        <span className="flex items-center gap-2">
          <span className="text-muted-foreground">₦</span>
          <input
            inputMode="numeric"
            value={amount}
            onChange={event => setAmount(event.target.value.replace(/[^0-9]/g, ''))}
            className="w-full bg-transparent font-display font-black text-2xl focus:outline-none"
            aria-label="Amount paid"
          />
        </span>
      </label>
      <MethodPick value={method} onChange={setMethod} />
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={onNotYet} className="h-11 rounded-xl bg-surface-2 border border-border font-display font-semibold text-sm">Not yet</button>
        <button
          type="button"
          onClick={() => { const value = Number(amount) || 0; if (value <= 0) { showToast('Type what you paid first', 'info'); return; } onPaid(value, method); }}
          className="h-11 rounded-xl bg-primary text-primary-foreground font-display font-bold text-sm active:scale-95 transition"
        >
          Yes, paid
        </button>
      </div>
      <button type="button" onClick={onSkip} className="w-full text-[11px] text-muted-foreground underline underline-offset-2">
        Not paying it this time
      </button>
    </>
  );
}
