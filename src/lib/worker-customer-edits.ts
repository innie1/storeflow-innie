/**
 * A worker's fix to a customer's name, number or address.
 *
 * A worker's phone sends a new customer once; a later fix to that customer
 * stayed on the phone, and the owner kept the old number. Each fix now waits
 * here until the cloud takes it (staff_update_customers, sent by
 * sendWorkerRecords), and the cloud keeps the old details and who changed them.
 */
export interface WorkerCustomerEdit { id: string; name: string; phone: string; address: string }

const key = (code: string) => `storeflow_staff_customer_edits_${code}`;

export function unsentCustomerEdits(code: string): WorkerCustomerEdit[] {
  try { const list = JSON.parse(localStorage.getItem(key(code)) || '[]'); return Array.isArray(list) ? list : []; } catch { return []; }
}

export function writeCustomerEdits(code: string, list: WorkerCustomerEdit[]): void {
  try { localStorage.setItem(key(code), JSON.stringify(list)); } catch { /* Kept for the next try. */ }
}

/** The newest fix for each customer wins. */
export function noteCustomerEdit(code: string, customer: { id?: string; name?: string; phone?: string; address?: string }): void {
  if (!customer.id) return;
  const edit = { id: customer.id, name: customer.name || '', phone: customer.phone || '', address: customer.address || '' };
  writeCustomerEdits(code, [...unsentCustomerEdits(code).filter(item => item.id !== edit.id), edit]);
}
