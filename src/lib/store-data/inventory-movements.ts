import { stockPrecision, historicalUnits } from '@/lib/inventory-sale-math';
import { StoreData, InventoryMovement } from '@/types/store';

export function recordInventoryMovement(
  store: StoreData,
  productId: string,
  movementType: 'Restock' | 'Sale' | 'Transfer' | 'Return' | 'Adjustment',
  quantity: number,
  user?: string,
  source?: string
): StoreData {
  const movement: InventoryMovement = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    productId,
    movementType,
    quantity: stockPrecision(quantity),
    date: new Date().toISOString(),
    user: user || 'Staff',
    source: source || 'System',
  };

  return {
    ...store,
    inventoryMovements: [movement, ...(store.inventoryMovements || [])],
  };
}

export function syncProductPerformance(store: StoreData): StoreData {
  if (!store || !store.products) return store;

  const sales = store.sales || [];
  const restocks = store.restocks || [];

  const restockCounts: Record<string, number> = {};
  restocks.forEach(r => {
    if (r.productId) {
      restockCounts[r.productId] = (restockCounts[r.productId] || 0) + 1;
    }
  });

  // One pass over the sales, not one per product: a year of a busy shop made
  // every checkout re-read every sale for every product.
  const byProduct = new Map<string, typeof sales>();
  for (const sale of sales) {
    const list = byProduct.get(sale.productId);
    if (list) list.push(sale); else byProduct.set(sale.productId, [sale]);
  }

  const updatedProducts = store.products.map(p => {
    const productSales = byProduct.get(p.id) || [];
    let unitsSold = 0, totalRevenue = 0, totalProfit = 0;
    let firstSaleAt = p.first_sale_at;
    let lastSoldAt = p.last_sold_at;
    let first = Infinity, last = -Infinity;
    for (const s of productSales) {
      unitsSold += historicalUnits(s, p);
      totalRevenue += s.total;
      totalProfit += s.profit;
      const t = new Date(s.date).getTime();
      if (t < first) { first = t; firstSaleAt = s.date; }
      if (t >= last) { last = t; lastSoldAt = s.date; }
    }

    let restockCount = p.restock_count;
    if (restockCount === undefined) {
      const computedCount = restockCounts[p.id] || 0;
      restockCount = computedCount + ((p.initialQuantity && p.initialQuantity > 0) ? 1 : 0);
      if (restockCount === 0 && p.quantity > 0) {
        restockCount = 1;
      }
    }

    return {
      ...p,
      restock_count: restockCount,
      units_sold: Math.round(unitsSold * 100) / 100,
      total_revenue: Math.round(totalRevenue * 100) / 100,
      total_profit: Math.round(totalProfit * 100) / 100,
      first_sale_at: firstSaleAt,
      last_sold_at: lastSoldAt,
    };
  });

  return {
    ...store,
    products: updatedProducts,
  };
}
