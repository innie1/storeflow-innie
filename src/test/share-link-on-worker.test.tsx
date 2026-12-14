import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { StoreData } from '@/types/store';
import StaffManagement from '@/components/StaffManagement';

vi.mock('@/components/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/cloud-reach', async original => ({ ...(await original<object>()), hasCloudSession: async () => true }));
vi.mock('@/lib/staff-join', async original => ({ ...(await original<object>()), listDevices: async () => ({ devices: [] }) }));

/** Asked by the owner: the worker's own menu, beside Edit worker, should share the link. */
describe('Share link on a laundry worker', () => {
  it('shares the invite from the worker menu', async () => {
    const share = vi.fn(async () => {});
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    const store = {
      id: 's', storeId: 'SF-L', storeName: 'Washlie', accessCode: 'LINK01', storeType: 'laundry', businessType: 'laundry',
      products: [], sales: [], customers: [], expenses: [], pendingPayments: [], cashBalance: 0, createdAt: new Date(2026, 0, 1).toISOString(),
      staffMembers: [{ id: 'p', name: 'Profit', role: 'manager', pin: '', pinHash: 'v1$x', permissions: { sales: true, inventory: false, reports: false, settings: false } }],
    } as unknown as StoreData;
    render(<StaffManagement store={store} onUpdate={vi.fn()} currentUser={{ role: 'owner', name: 'Owner' }} />);
    await screen.findByText('No phones yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Manage Profit' }));
    fireEvent.click(screen.getByRole('button', { name: /Share link/ }));
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(String((share.mock.calls[0] as unknown as [{ text: string }])[0].text)).toContain('SF-L');
  });
});
