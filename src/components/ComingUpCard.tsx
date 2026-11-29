import { useMemo } from 'react';
import { CalendarClock } from 'lucide-react';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { comingUp, costPlan, daysAway, whenInWords, REMIND_DAYS_BEFORE } from '@/lib/cost-plan';
import type { StoreData } from '@/types/store';

const naira = (value: number) => `₦${Math.round(value).toLocaleString()}`;

/**
 * The next costs that come round - soap, light, salaries, rent - soonest
 * first, on the home screen. Those within two days are marked.
 */
export default function ComingUpCard({ store }: { store: StoreData }) {
  const version = useShopLaundryVersion();
  const lines = useMemo(() => comingUp(costPlan(store)), [store, version]);
  if (!lines.length) return null;

  return (
    <section className="rounded-2xl border border-border bg-card p-4 space-y-2" data-coming-up aria-label="Coming up">
      <h3 className="font-display font-bold text-sm flex items-center gap-1.5"><CalendarClock className="w-4 h-4" /> Coming up</h3>
      <div>
        {lines.map(line => {
          const soon = daysAway(line.nextDue as number) <= REMIND_DAYS_BEFORE;
          return (
            <div key={line.key} className="flex items-center justify-between gap-3 py-2 border-t border-border/60 text-sm">
              <span className="min-w-0 truncate">{line.label} · {naira(line.amount)}</span>
              <span className={`shrink-0 text-xs ${soon ? 'text-warning font-bold' : 'text-muted-foreground'}`}>{whenInWords(line.nextDue as number)}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
