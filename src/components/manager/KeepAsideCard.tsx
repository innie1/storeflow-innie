import { useMemo } from 'react';
import { PiggyBank } from 'lucide-react';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { costPlan } from '@/lib/cost-plan';
import type { StoreData } from '@/types/store';

const naira = (value: number) => `₦${Math.round(Math.abs(value)).toLocaleString()}`;
/** A day's share, rounded to ₦10 so it reads as money, not a sum. */
const tens = (value: number) => `₦${(Math.round(value / 10) * 10).toLocaleString()}`;

/**
 * How much of today's money is already spoken for.
 *
 * Every cost that comes back - rent, each salary, the bills set up in
 * Expenses, and soap, light and fuel learned from the buys - with what a day
 * of it comes to. Replaces the card that only knew the rent.
 */
export default function KeepAsideCard({ store }: { store: StoreData }) {
  const version = useShopLaundryVersion();
  const plan = useMemo(() => costPlan(store), [store, version]);
  if (!plan.lines.length) return null;
  const short = plan.freeToday < 0;
  const learned = plan.lines.some(line => line.learned);
  const set = plan.lines.some(line => !line.learned);

  return (
    <div className="p-4 rounded-2xl bg-card shadow-card space-y-3" data-keep-aside>
      <div>
        <h3 className="font-display font-bold text-sm flex items-center gap-1.5"><PiggyBank className="w-4 h-4" /> Keep aside</h3>
        <p className="text-[11px] text-muted-foreground">So rent, salaries, soap and light are never a surprise</p>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div className="p-2.5 rounded-lg bg-surface-2">
          <p className="text-[10px] text-muted-foreground">Came in today</p>
          <p className="font-display font-bold text-sm">{naira(plan.receivedToday)}</p>
        </div>
        <div className="p-2.5 rounded-lg bg-warning/10 border border-warning/20">
          <p className="text-[10px] text-warning">Keep aside</p>
          <p className="font-display font-bold text-sm text-warning">{tens(plan.keepToday)}</p>
        </div>
        <div className={`p-2.5 rounded-lg ${short ? 'bg-destructive/10 border border-destructive/20' : 'bg-success/10 border border-success/20'}`}>
          <p className={`text-[10px] ${short ? 'text-destructive' : 'text-success'}`}>{short ? 'Short by' : 'Free to use'}</p>
          <p className={`font-display font-bold text-sm ${short ? 'text-destructive' : 'text-success'}`}>{naira(plan.freeToday)}</p>
        </div>
      </div>

      <table className="w-full text-xs" data-keep-aside-table>
        <thead>
          <tr className="text-[10px] text-muted-foreground text-left">
            <th className="font-normal pb-1">Cost</th>
            <th className="font-normal pb-1">How often</th>
            <th className="font-normal pb-1 text-right">A day</th>
          </tr>
        </thead>
        <tbody>
          {plan.lines.map(line => (
            <tr key={line.key} className="border-t border-border/60">
              <td className="py-1.5 pr-2 font-display font-semibold">{line.label}</td>
              <td className="py-1.5 pr-2 text-muted-foreground">{line.howOften}</td>
              <td className="py-1.5 text-right font-medium">{tens(line.perDay)}</td>
            </tr>
          ))}
          <tr className="border-t border-border font-display font-bold">
            <td className="py-1.5">Total</td>
            <td />
            <td className="py-1.5 text-right">{tens(plan.perDay)}</td>
          </tr>
        </tbody>
      </table>

      <p className="text-[11px] text-muted-foreground leading-relaxed">
        {set && 'Rent, salaries and bills come from your settings. '}
        {learned && 'Soap and light are learned from how often you buy them, and get more exact with every buy.'}
      </p>
    </div>
  );
}
