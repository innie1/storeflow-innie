import { useMemo } from 'react';
import { Scale } from 'lucide-react';
import { useShopLaundryVersion } from '@/hooks/use-shop-laundry';
import { fairCostCheck, fairCostHint, fairCostSentence } from '@/lib/fair-cost';
import type { StoreData } from '@/types/store';

const naira = (value: number) => `₦${Math.round(Math.abs(value)).toLocaleString()}`;
const pct = (value: number | null) => (value === null ? '' : `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.round(Math.abs(value))}%`);

/**
 * Did costs grow fairly? Each cost against the clothes it was used on, so a
 * busier month is not read as a more expensive one.
 */
export default function FairCostCard({ store }: { store: StoreData }) {
  const version = useShopLaundryVersion();
  const check = useMemo(() => fairCostCheck(store), [store, version]);
  if (!check) return null;
  const saved = check.saved >= 0;

  return (
    <div className="p-4 rounded-2xl bg-card shadow-card space-y-3" data-fair-cost>
      <div>
        <h3 className="font-display font-bold text-sm flex items-center gap-1.5"><Scale className="w-4 h-4" /> Did costs grow fairly?</h3>
        <p className="text-[11px] text-muted-foreground">{check.nowLabel} against {check.beforeLabel.toLowerCase()}</p>
      </div>

      <p className="text-sm leading-snug">{fairCostSentence(check)}</p>

      <div className="grid grid-cols-3 gap-2">
        <div className="p-2.5 rounded-lg bg-surface-2">
          <p className="text-[10px] text-muted-foreground">Clothes</p>
          <p className="font-display font-bold text-sm">{check.clothesNow.toLocaleString()} <span className={`text-[10px] ${(check.clothesPct || 0) >= 0 ? 'text-success' : 'text-warning'}`}>{pct(check.clothesPct)}</span></p>
          <p className="text-[10px] text-muted-foreground">before {check.clothesBefore.toLocaleString()}</p>
        </div>
        <div className="p-2.5 rounded-lg bg-surface-2">
          <p className="text-[10px] text-muted-foreground">Costs</p>
          <p className="font-display font-bold text-sm">{naira(check.costNow)} <span className="text-[10px] text-muted-foreground">{pct(check.costPct)}</span></p>
          <p className="text-[10px] text-muted-foreground">before {naira(check.costBefore)}</p>
        </div>
        <div className={`p-2.5 rounded-lg ${saved ? 'bg-success/10 border border-success/20' : 'bg-destructive/10 border border-destructive/20'}`}>
          <p className={`text-[10px] ${saved ? 'text-success' : 'text-destructive'}`}>{saved ? 'Saved' : 'Lost'}</p>
          <p className={`font-display font-bold text-sm ${saved ? 'text-success' : 'text-destructive'}`}>{naira(check.saved)}</p>
          <p className={`text-[10px] ${saved ? 'text-success' : 'text-destructive'}`}>at last month's rate</p>
        </div>
      </div>

      <table className="w-full text-xs table-fixed" data-fair-cost-table>
        <thead>
          <tr className="text-[10px] text-muted-foreground text-left">
            <th className="font-normal pb-1 w-[22%]">Cost</th>
            <th className="font-normal pb-1">Cost</th>
            <th className="font-normal pb-1">A piece</th>
            <th className="font-normal pb-1 text-right w-[26%]">Result</th>
          </tr>
        </thead>
        <tbody>
          {check.rows.map(row => (
            <tr key={row.key} className="border-t border-border/60">
              <td className="py-1.5 pr-1 font-display font-semibold truncate">{row.label}</td>
              <td className="py-1.5 pr-1 text-muted-foreground">{naira(row.before.cost)} → {naira(row.now.cost)}</td>
              <td className="py-1.5 pr-1 text-muted-foreground">{naira(row.before.perPiece)} → {naira(row.now.perPiece)}</td>
              <td className={`py-1.5 text-right font-medium ${Math.abs(row.saved) < 100 ? 'text-muted-foreground' : row.saved > 0 ? 'text-success' : 'text-destructive'}`}>
                {Math.abs(row.saved) < 100 ? 'Same' : `${row.saved > 0 ? 'Saved' : 'Lost'} ${naira(row.saved)}`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="text-[11px] text-muted-foreground leading-relaxed">
        {fairCostHint(check)} Soap and light are counted as they are used up, not on the day they are bought.
      </p>
    </div>
  );
}
