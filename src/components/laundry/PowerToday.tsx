import { useEffect, useState } from 'react';
import { Zap } from 'lucide-react';
import type { StoreData } from '@/types/store';
import { isWorkerCopy } from '@/lib/staff-session';
import { POWER_SOURCES, powerSourceOn, setPowerToday, workerPowerDay, type PowerSource } from '@/lib/power-days';

/**
 * Light, generator or both, for today. The light bill is used up only on light
 * days and the fuel only on generator days, so a day on the generator no
 * longer makes the light look as if it is running out.
 */
export default function PowerToday({ store, onUpdate }: { store: StoreData; onUpdate?: (store: StoreData) => void }) {
  const worker = isWorkerCopy(store);
  const [source, setSource] = useState<PowerSource>(() => powerSourceOn(store.powerDays, Date.now()));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!worker) return;
    workerPowerDay().then(result => { if (result.source) setSource(result.source); });
  }, [worker]);

  const pick = async (next: PowerSource) => {
    if (next === source || saving) return;
    setError('');
    if (!worker) {
      onUpdate?.(setPowerToday(store, next, 'Owner'));
      setSource(next);
      return;
    }
    setSaving(true);
    const result = await workerPowerDay(next);
    setSaving(false);
    if (result.error) setError(result.error);
    else setSource(next);
  };

  return (
    <section aria-label="Power today" className="rounded-2xl border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground flex items-center gap-1.5"><Zap className="w-3.5 h-3.5" /> Power today</p>
      <div className="mt-2 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Power today">
        {POWER_SOURCES.map(option => (
          <button key={option.id} type="button" role="radio" aria-checked={source === option.id} disabled={saving}
            onClick={() => pick(option.id)}
            className={`h-10 rounded-xl text-sm font-bold ${source === option.id ? 'bg-primary text-primary-foreground' : 'bg-surface-2 text-foreground'}`}>
            {option.label}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground mt-2">
        {error || 'The light bill counts only on light days, and fuel only on generator days.'}
      </p>
    </section>
  );
}
