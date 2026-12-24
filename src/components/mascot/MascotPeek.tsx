import { useEffect, useRef, useState } from 'react';
import Mascot, { type MascotMood } from '@/components/Mascot';
import type { StoreData } from '@/types/store';
import { monthInsights } from '@/lib/month-insights';
import { uncollectedBundles } from '@/lib/uncollected';
import { isServiceShop } from '@/lib/flow-service-brain';
import { shopLaundryRecords } from '@/lib/shop-laundry';

const naira = (n: number) => `₦${Math.round(n).toLocaleString()}`;
const EVERY = 30 * 60_000;
const SHOWN = 9_000;
const DAY = 86_400_000;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
type Line = { text: string; mood: MascotMood };

/**
 * What the mascot can say right now, from the shop's own figures, most useful
 * first. Money only for whoever may see it; workers hear about the work.
 */
export function peekLines(store: StoreData, seesMoney: boolean, now: number = Date.now()): Line[] {
  const lines: Line[] = [];
  const service = isServiceShop(store);
  if (service) {
    const today = new Date(now); today.setHours(0, 0, 0, 0);
    const start = today.getTime(), end = start + DAY;
    let records: ReturnType<typeof shopLaundryRecords> = [];
    try { records = shopLaundryRecords(String(store.accessCode || '')); } catch { /* none readable */ }
    const open = records.filter(r => r.workflowStage !== 'ready' && r.workflowStage !== 'collected' && r.promisedFor);
    const late = open.filter(r => Date.parse(r.promisedFor!) < start).length;
    const due = open.filter(r => { const t = Date.parse(r.promisedFor!); return t >= start && t < end; }).length;
    if (late) lines.push({ text: `${plural(late, 'bundle is', 'bundles are')} past the promised day. Those first?`, mood: 'concerned' });
    if (due) lines.push({ text: `${plural(due, 'bundle is', 'bundles are')} promised for today.`, mood: 'thinking' });
    const ready = uncollectedBundles(store, now);
    const oldest = ready.list[0];
    if (oldest && ready.longestDays >= 3) lines.push({ text: `${oldest.customerName.split(' ')[0] || 'A customer'}'s clothes have waited ${ready.longestDays} days on the shelf. A quick call?`, mood: 'thinking' });
    else if (ready.count) lines.push({ text: `${plural(ready.count, 'bundle is', 'bundles are')} ready for pickup.`, mood: 'happy' });
    if (seesMoney && ready.toPay > 0) lines.push({ text: `${naira(ready.toPay)} comes in when the ready clothes are collected.`, mood: 'thinking' });
  } else {
    const level = Number(store.managerSettings?.minStockThreshold) || 5;
    const low = (store.products || []).filter(p => !p.isService && !p.discontinued && Number(p.quantity) <= (Number(p.reorderLevel) || level));
    if (low.length === 1) lines.push({ text: `${low[0].name} is running low.`, mood: 'concerned' });
    else if (low.length) lines.push({ text: `${low.length} items are running low, ${low[0].name} first.`, mood: 'concerned' });
  }
  if (seesMoney) {
    try {
      const month = monthInsights(store);
      if (!month.report?.costsLearning && month.profit < 0) lines.push({ text: `This month is ${naira(-month.profit)} short so far. One good day closes a lot of that.`, mood: 'concerned' });
      else if (month.profit > 0) lines.push({ text: `This month is ${naira(month.profit)} ahead so far. Keep it going!`, mood: 'celebrating' });
    } catch { /* figures not ready */ }
  }
  if (!lines.length) lines.push({ text: service ? 'All quiet. A good time to fold and shelve.' : "All quiet. Let's make money today!", mood: 'happy' });
  return lines;
}

/** The first line, kept for callers that want one. */
export const peekLine = (store: StoreData, seesMoney: boolean): Line => peekLines(store, seesMoney)[0];

/**
 * The mascot slides in from the side now and then with one thing worth knowing,
 * a different one each time, then slides away. Owner and workers only.
 */
export default function MascotPeek({ store, seesMoney }: { store: StoreData; seesMoney: boolean }) {
  const [line, setLine] = useState<Line | null>(null);
  const [leaving, setLeaving] = useState(false);
  const latest = useRef(store);
  latest.current = store;
  const turn = useRef(0);
  useEffect(() => {
    let hide: ReturnType<typeof setTimeout> | undefined, gone: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      if (document.hidden) return;
      let lines: Line[];
      try { lines = peekLines(latest.current, seesMoney); } catch { return; }
      setLeaving(false);
      setLine(lines[turn.current++ % lines.length]);
      clearTimeout(hide); clearTimeout(gone);
      hide = setTimeout(() => { setLeaving(true); gone = setTimeout(() => setLine(null), 400); }, SHOWN);
    };
    const first = setTimeout(show, 4_000);
    const again = setInterval(show, EVERY);
    return () => { clearTimeout(first); clearInterval(again); clearTimeout(hide); clearTimeout(gone); };
  }, [seesMoney]);
  if (!line) return null;
  return (
    <button type="button" onClick={() => setLeaving(true)} onAnimationEnd={() => { if (leaving) setLine(null); }} aria-label="Close"
      className={`fixed right-2 bottom-24 z-40 flex items-end gap-1 max-w-[82vw] text-left motion-reduce:animate-none ${leaving ? 'animate-peek-out' : 'animate-peek-in'}`}>
      <span className="mb-7 rounded-2xl rounded-br-sm bg-card border border-border shadow-card px-3 py-2 text-xs font-medium leading-snug text-foreground origin-bottom-right animate-bubble-pop motion-reduce:animate-none">{line.text}</span>
      <Mascot size={60} mood={line.mood} />
    </button>
  );
}
