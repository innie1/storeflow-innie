import { describe, expect, it } from 'vitest';
import { classifyReminderDelivery, reminderIsComplete } from '../../supabase/functions/check-order-deadlines/delivery';

describe('pickup reminder delivery', () => {
  it('retries only the device with a temporary failure and waits before marking the order', () => {
    const first = classifyReminderDelivery([{ id: 'phone' }, { id: 'tablet' }, { id: 'old' }], [
      { status: 'fulfilled', value: null },
      { status: 'rejected', reason: { statusCode: 503 } },
      { status: 'rejected', reason: { statusCode: 410 } },
    ]);
    expect(first).toEqual({ sent: ['phone'], expired: ['old'], pending: 1 });
    expect(reminderIsComplete(0, first)).toBe(false);
    const retry = classifyReminderDelivery([{ id: 'tablet' }], [{ status: 'fulfilled', value: null }]);
    expect(reminderIsComplete(first.sent.length, retry)).toBe(true);
  });

  it('does not report success without an accepted push', () => {
    const result = classifyReminderDelivery([{ id: 'old' }], [{ status: 'rejected', reason: { status: 410 } }]);
    expect(reminderIsComplete(0, result)).toBe(false);
    expect(reminderIsComplete(0, { sent: [], pending: 0 })).toBe(false);
  });
});
