import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { dayKey } from '@/lib/day-records';
import type { LocalLaundryRecord } from '@/lib/laundry-offline';
import { clockTime, shortDay, type WorkerReport } from '@/lib/worker-report';

interface Activity {
  ref: string;
  at: number;
  intake: boolean;
  changes: Map<string, string>;
}

export default function WorkerOrderDays({ report, bundles }: { report: WorkerReport; bundles: LocalLaundryRecord[] }) {
  const [expanded, setExpanded] = useState<string | null>();
  const records = new Map(bundles.map(bundle => [bundle.clientRef, bundle]));
  const labels = new Map(report.moveCounts.map(step => [step.stage, step.label]));
  const groups = new Map<string, Map<string, Activity>>();

  function add(ref: string, at: number, stage?: string) {
    const key = dayKey(at);
    let orders = groups.get(key);
    if (!orders) {
      orders = new Map();
      groups.set(key, orders);
    }
    let order = orders.get(ref);
    if (!order) {
      order = { ref, at, intake: false, changes: new Map() };
      orders.set(ref, order);
    }
    order.at = Math.min(order.at, at);
    if (stage) order.changes.set(stage, clockTime(at));
    else order.intake = true;
  }

  for (const order of report.takenIn) add(order.clientRef, order.at);
  for (const move of report.moves) add(move.clientRef, move.at, move.stage);
  const days = [...groups].sort(([first], [second]) => first.localeCompare(second));
  const openDay = expanded === undefined ? days[0]?.[0] : expanded;

  if (!days.length) return <p className="text-sm text-muted-foreground">No laundry orders recorded for this period.</p>;

  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">{report.takenIn.length} bundles taken in · {report.takenInPieces} pieces</p>
      {days.map(([day, orders]) => {
        const list = [...orders.values()].sort((first, second) => first.at - second.at);
        const intake = list.filter(order => order.intake);
        const pieces = intake.reduce((sum, order) => sum + (records.get(order.ref)?.pieceCount ?? 0), 0);
        const ready = list.filter(order => order.changes.has('ready')).length;
        const collected = list.filter(order => order.changes.has('collected')).length;
        const open = openDay === day;
        return (
          <section key={day} className="overflow-hidden rounded-xl border border-border bg-surface-2/40">
            <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? null : day)} className="flex min-h-12 w-full items-center justify-between gap-2 px-3 py-2.5 text-left">
              <span className="min-w-0">
                <span className="block font-display font-bold">{shortDay(list[0].at)}</span>
                <span className="block text-xs text-muted-foreground">
                  {[
                    intake.length > 0 && `${intake.length} taken in · ${pieces} ${pieces === 1 ? 'piece' : 'pieces'}`,
                    ready > 0 && `${ready} made ready`,
                    collected > 0 && `${collected} handed back`,
                    !intake.length && !ready && !collected && `${list.length} worked on`,
                  ].filter(Boolean).join(' · ')}
                </span>
              </span>
              <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground ${open ? 'rotate-180' : ''}`} />
            </button>
            {open && list.map(activity => {
              const bundle = records.get(activity.ref);
              if (!bundle) return null;
              return (
                <details key={activity.ref} className="group border-t border-border">
                  <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
                    <span className="min-w-0">
                      <span className="block break-words text-sm font-semibold">{bundle.customerName || 'Walk-in customer'}{bundle.tagCode && ` · ${bundle.tagCode}`}</span>
                      <span className="block text-xs text-muted-foreground">{clockTime(activity.at)} · {bundle.pieceCount} {bundle.pieceCount === 1 ? 'piece' : 'pieces'}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground group-open:rotate-90" />
                  </summary>
                  <div className="space-y-1 px-3 pb-3 text-xs text-muted-foreground">
                    {bundle.serviceName && <p>{bundle.serviceName}</p>}
                    {!!bundle.garments?.length && <p>{bundle.garments.map(item => `${item.quantity} × ${item.garmentType}`).join(' · ')}</p>}
                    {activity.intake && <p>Taken in</p>}
                    {[...activity.changes].map(([stage, at]) => <p key={stage}>{labels.get(stage)} · {at}</p>)}
                  </div>
                </details>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
