import { totalSavings } from '@/lib/savings-book';
import { historicalUnits } from '@/lib/inventory-sale-math';
import { StoreData } from '@/types/store';
import { getLowStockThreshold } from '@/lib/settings';
import { sumOperatingExpenses, sumStockPurchases } from './money';

export function getTopSellers(store: StoreData, limit = 5): { name: string; totalSold: number; revenue: number }[] {
  const map = new Map<string, { name: string; totalSold: number; revenue: number }>();
  store.sales.forEach(s => {
    const existing = map.get(s.productId) || { name: s.productName, totalSold: 0, revenue: 0 };
    existing.totalSold += historicalUnits(s, store.products.find(p => p.id === s.productId));
    existing.revenue += s.total;
    map.set(s.productId, existing);
  });
  return Array.from(map.values()).sort((a, b) => b.totalSold - a.totalSold).slice(0, limit);
}

export function getDashboardStats(store: StoreData) {
  const totalRevenue = store.sales.reduce((sum, s) => sum + s.total, 0);
  const totalProfit = store.sales.reduce((sum, s) => sum + s.profit, 0);
  const activeProducts = store.products.filter(p => !p.discontinued);
  const totalProducts = activeProducts.length;
  const threshold = getLowStockThreshold();
  const lowStockProducts = activeProducts.filter(p => p.quantity <= threshold);
  // Customers served, not item lines: one basket of three items is one sale.
  const totalSales = new Set(store.sales.map(s => s.transactionId || s.id)).size;
  // A worker's phone is never sent cost prices, so a missing one counts as nothing rather than NaN.
  const inventoryValue = store.products.reduce((sum, p) => sum + (Number(p.costPrice) || 0) * (Number(p.quantity) || 0), 0);
  const totalExpenses = sumOperatingExpenses(store);
  const stockPurchases = sumStockPurchases(store);
  const savingsSaved = totalSavings(store);
  const netIncome = totalRevenue - totalExpenses - savingsSaved;
  // What the shop actually made: profit on what was sold, less the running costs.
  // netIncome above never takes off what the goods cost, so it is not a profit.
  const netProfit = totalProfit - totalExpenses;
  return { totalRevenue, totalProfit, netProfit, totalProducts, lowStockProducts, totalSales, inventoryValue, totalExpenses, stockPurchases, netIncome };
}
