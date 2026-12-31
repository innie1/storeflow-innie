/**
 * Alerts that reach the owner's phone with StoreFlow closed.
 *
 * Each is off until the owner turns it on, and the switch is kept with the
 * shop (managerSettings.phoneAlerts) because the cloud decides whether to send:
 * a switch kept only on the phone could not stop the push leaving. New order
 * alerts are not here on purpose - they always go, as before.
 */
export type PhoneAlertKey =
  | 'paymentIn' | 'paymentUndo' | 'priceRequest' | 'stockLoss'
  | 'jobs' | 'stockExpenses' | 'staff' | 'dailySummary';

export const PHONE_ALERTS: { key: PhoneAlertKey; label: string; description: string; group?: true }[] = [
  { key: 'paymentIn', label: 'Payment received', description: 'Every payment taken, with the amount and customer.' },
  { key: 'paymentUndo', label: 'Payment undone or changed', description: 'When someone takes a payment back, and why.' },
  { key: 'priceRequest', label: 'Worker price change requests', description: 'A worker wants to change prices and is waiting for your OK.' },
  { key: 'stockLoss', label: 'Stock loss', description: 'A stock count comes up short (missing or damaged).' },
  { key: 'jobs', label: 'Jobs', description: 'Clothes ready, clothes handed out, and customers who still owe.', group: true },
  { key: 'stockExpenses', label: 'Stock and expenses', description: 'Stock running low, and fuel, salary or other expenses.', group: true },
  { key: 'staff', label: 'Staff', description: 'Clock-in and shift close.', group: true },
  { key: 'dailySummary', label: 'Daily summary', description: "One alert at 7:30 PM with the day's sales.", group: true },
];
