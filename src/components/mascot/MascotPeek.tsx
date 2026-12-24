import { useEffect, useRef, useState } from 'react';
import Mascot, { type MascotMood } from '@/components/Mascot';
import type { StoreData } from '@/types/store';
import { monthInsights } from '@/lib/month-insights';
import { uncollectedBundles } from '@/lib/uncollected';
import { isServiceShop } from '@/lib/flow-service-brain';

const naira = (n: number) => `₦${Math.round(n).toLocaleString()}`;
const EVERY = 30 * 60_000;
const SHOWN = 9_000;

/**
 * One line from the shop's own figures, the same ones the Report shows. Money
 * only for whoever may see it; workers hear about the work.
 */
export function peekLine(store: StoreData, seesMoney: boolean): { text: string; mood: MascotMood } {
  const ready = isServiceShop(store) ? uncollectedBundles(store) : null;
  if (!seesMoney) {
    return ready && ready.count > 0
      ? { text: `${ready.count} ${ready.count === 1 ? 'bundle is' : 'bundles are'} ready for pickup. A call could bring the customer in.`, mood: 'thinking' }
      : { text: "Let's make money today!", mood: 'happy' };
  }
  const month = monthInsights(store);
  if (!month.report?.costsLearning && month.profit < 0) return { text: `This month is ${naira(-month.profit)} short so far. Let's make money!`, mood: 'concerned' };
  if (ready && ready.toPay > 0) return { text: `${naira(ready.toPay)} is waiting on ready clothes.`, mood: 'thinking' };
  if (month.profit > 0) return { text: `This month is ${naira(month.profit)} ahead so far. Keep it going!`, mood: 'celebrating' };
  return { text: "Let's make money today!", mood: 'happy' };
}

/** The mascot slides in from the side now and then with one thing worth knowing. Owner and workers only. */
export default function MascotPeek({ store, seesMoney }: { store: StoreData; seesMoney: boolean }) {
  const [line, setLine] = useState<{ text: string; mood: MascotMood } | null>(null);
  // The latest figures each time it comes in, without restarting the timers on every change.
  const latest = useRef(store);
  latest.current = store;
  useEffect(() => {
    let hide: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      if (document.hidden) return;
      try { setLine(peekLine(latest.current, seesMoney)); } catch { return; }
      clearTimeout(hide);
      hide = setTimeout(() => setLine(null), SHOWN);
    };
    const first = setTimeout(show, 4_000);
    const again = setInterval(show, EVERY);
    return () => { clearTimeout(first); clearInterval(again); clearTimeout(hide); };
  }, [seesMoney]);
  if (!line) return null;
  return (
    <button type="button" onClick={() => setLine(null)} aria-label="Close"
      className="fixed right-2 bottom-24 z-40 flex items-end gap-1.5 animate-slide-in-right max-w-[80vw] text-left">
      <span className="mb-6 rounded-2xl rounded-br-sm bg-card border border-border shadow-card px-3 py-2 text-xs font-medium text-foreground">{line.text}</span>
      <Mascot size={56} mood={line.mood} />
    </button>
  );
}
