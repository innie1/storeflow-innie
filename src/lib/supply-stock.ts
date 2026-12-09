import type { StoreData, SupplyItem } from '@/types/store';

export interface LaundryPacking {
  supplyId?: string;
  quantity: number;
  at: string;
}

export function stockUnits(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000;
}

export function readLaundryPacking(value: unknown): LaundryPacking | undefined {
  const entry = value as Partial<LaundryPacking> | null;
  if (!entry || !stockUnits(entry.quantity) || typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at))) return;
  if (entry.quantity > 0 && (typeof entry.supplyId !== 'string' || !/^[a-z0-9_-]{1,100}$/i.test(entry.supplyId))) return;
  return { quantity: entry.quantity, supplyId: entry.quantity ? entry.supplyId : undefined, at: entry.at };
}

export function supplyStock(
  item: SupplyItem,
  expenses: StoreData['expenses'],
  orders: readonly { packing?: LaundryPacking }[],
) {
  const countedAt = Date.parse(item.stockCount?.at || '');
  const afterCount = (at: string) => !Number.isFinite(countedAt) || Date.parse(at) > countedAt;
  const used = orders.reduce((total, { packing }) => packing?.supplyId === item.id && afterCount(packing.at)
    ? total + packing.quantity : total, 0);
  const bought = (expenses || []).reduce((total, expense) => {
    const purchase = expense.supplyPurchase;
    return purchase?.supplyId === item.id && afterCount(expense.date)
      ? total + purchase.packs * purchase.unitsPerPack : total;
  }, 0);
  const balance = item.stockCount ? item.stockCount.quantity + bought - used : null;
  return { bought, used, balance, low: balance !== null && item.lowStockAt !== undefined && balance <= item.lowStockAt };
}

export function saveSupplyStockSettings(
  items: SupplyItem[],
  supplyId: string,
  settings: Pick<SupplyItem, 'stockCount' | 'lowStockAt' | 'bagsPerReadyOrder'>,
): SupplyItem[] {
  return items.map(item => {
    if (item.id === supplyId) return { ...item, ...settings };
    if (settings.bagsPerReadyOrder && item.bagsPerReadyOrder) return { ...item, bagsPerReadyOrder: undefined };
    return item;
  });
}
