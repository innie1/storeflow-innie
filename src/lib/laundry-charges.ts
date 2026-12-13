export interface LaundryCharge {
  total?: number;
  deliveryFee?: number;
  fulfillment?: string;
}

/** Intake already includes the run fee in total. Never add it to an invoice again. */
export function laundryCharges(order: LaundryCharge) {
  const total = Math.max(0, Number(order.total) || 0);
  const fee = Number(order.deliveryFee ?? 0);
  const invalid = !Number.isFinite(fee) || fee < 0 || fee > total;
  const valid = invalid ? 0 : fee;
  const pickup = order.fulfillment === 'pickup' ? valid : 0;
  const delivery = order.fulfillment === 'delivery' ? valid : 0;
  return { total, laundry: total - valid, pickup, delivery, other: valid - pickup - delivery, invalid };
}

export function sumCharges(orders: LaundryCharge[]) {
  const sums = { total: 0, laundry: 0, pickup: 0, delivery: 0, other: 0, invalid: false };
  for (const order of orders) {
    const row = laundryCharges(order);
    sums.total += row.total;
    sums.laundry += row.laundry;
    sums.pickup += row.pickup;
    sums.delivery += row.delivery;
    sums.other += row.other;
    sums.invalid ||= row.invalid;
  }
  return sums;
}

/** Payments cover the whole invoice, including any run fee. Older invoices may have only one field. */
export function invoiceAmounts(total: number, invoice?: { paid?: number; balance?: number; writtenOffAmount?: number }) {
  const valid = (n: unknown) => n != null && Number.isFinite(n) && Number(n) >= 0;
  const waived = valid(invoice?.writtenOffAmount) ? Math.min(total, Number(invoice?.writtenOffAmount)) : 0;
  const available = total - waived;
  const hasPaid = valid(invoice?.paid), hasBalance = valid(invoice?.balance);
  const unpaid = hasBalance ? Math.min(available, Number(invoice?.balance))
    : hasPaid ? Math.max(0, available - Number(invoice?.paid)) : 0;
  const paid = hasPaid ? Math.min(available - unpaid, Number(invoice?.paid))
    : hasBalance ? available - unpaid : 0;
  return { paid, unpaid, waived, unknown: Math.max(0, available - unpaid - paid) };
}
