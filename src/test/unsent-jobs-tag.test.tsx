import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A worker's phone says, small, beside the date, how many jobs the owner has
 * not got yet - and says nothing once they have all gone.
 */

let records: Array<{ syncStatus: string }> = [];
vi.mock('@/lib/laundry-offline', () => ({
  LAUNDRY_LOCAL_CHANGED_EVENT: 'storeflow:laundry-local-changed',
  LAUNDRY_SYNC_CHANGED_EVENT: 'storeflow:laundry-sync-changed',
  getLocalLaundryRecords: () => records,
}));

import UnsentJobsTag from '@/components/laundry/UnsentJobsTag';

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

afterEach(() => { records = []; setOnline(true); });

describe('jobs not sent yet', () => {
  it('counts the jobs still on the worker phone', () => {
    records = [{ syncStatus: 'pending' }, { syncStatus: 'synced' }, { syncStatus: 'pending' }];
    render(<UnsentJobsTag accessCode="STAFF-ABC" />);
    expect(screen.getByRole('status').textContent).toContain('2 not sent');
  });

  it('shows nothing when everything has gone', () => {
    records = [{ syncStatus: 'synced' }];
    const { container } = render(<UnsentJobsTag accessCode="STAFF-ABC" />);
    expect(container.textContent).toBe('');
  });

  it('is not shown on the shop phone', () => {
    records = [{ syncStatus: 'pending' }];
    const { container } = render(<UnsentJobsTag accessCode="SHOP123" />);
    expect(container.textContent).toBe('');
  });

  it('goes away when the last job is sent', () => {
    records = [{ syncStatus: 'pending' }];
    render(<UnsentJobsTag accessCode="STAFF-ABC" />);
    expect(screen.getByRole('status')).toBeTruthy();
    records = [{ syncStatus: 'synced' }];
    act(() => { window.dispatchEvent(new CustomEvent('storeflow:laundry-sync-changed')); });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says it will send on its own when there is no internet', () => {
    setOnline(false);
    records = [{ syncStatus: 'pending' }];
    render(<UnsentJobsTag accessCode="STAFF-ABC" />);
    expect(screen.getByRole('status').getAttribute('title')).toMatch(/no internet/i);
  });
});
