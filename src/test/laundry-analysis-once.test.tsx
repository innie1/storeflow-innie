import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { StoreData } from '@/types/store';
import BusinessAnalytics from '@/components/analytics/BusinessAnalytics';
import LaundryFlowCard from '@/components/laundry/LaundryFlowCard';
import Manager from '@/components/Manager';
import { laundryLocalStorageKey } from '@/lib/laundry-offline';

/**
 * The clothes-and-money section went on top of the page that was already there,
 * so a laundry's Analysis said the same figures three times, had two sets of
 * range buttons, and listed its days twice. Each thing is now said once.
 */

const CODE = 'ONCETEST';
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600000).toISOString();
const record = (ref: string, total: number, hours: number) => ({
  clientRef: ref, accessCode: CODE, tagCode: ref.toUpperCase(), customerName: `C ${ref}`, createdAt: hoursAgo(hours),
  total, pieceCount: 5, workflowStage: 'ready', syncStatus: 'synced', garments: [],
});
const shop = (extra: object = {}) => ({
  accessCode: CODE, storeName: 'Washlie', storeType: 'laundry', businessType: 'laundry', products: [], customers: [], expenses: [], restocks: [],
  simpleOnboarding: { complete: true }, createdAt: hoursAgo(24 * 90), managerSettings: {},
  sales: [{ id: 's1', date: hoursAgo(2), total: 4000, profit: 4000, productId: 'x', productName: 'x', quantity: 1, unitPrice: 4000 }],
  pendingPayments: [{ id: 'laundry-a', paid: 4000, balance: 0, total: 4000, status: 'paid', items: [], customerName: 'C a', createdAt: hoursAgo(30) }],
  ...extra,
}) as unknown as StoreData;

beforeEach(() => {
  localStorage.setItem(laundryLocalStorageKey(CODE), JSON.stringify([record('a', 4000, 30), record('b', 4500, 40), record('c', 5000, 50)]));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("a laundry's Analysis page", () => {
  it('says the figures once, in Clothes and money', () => {
    render(<BusinessAnalytics store={shop()} />);
    expect(screen.getByRole('region', { name: 'Clothes and money' })).toBeTruthy();
    for (const repeated of ['Jobs taken in', 'Work taken in', 'Still owed', 'Customer journey', 'What this means']) {
      expect(screen.queryByText(repeated)).toBeNull();
    }
    // The selected-range cards show the collection and payment totals.
    // The graph keeps its legend and the weekly report has its own selector.
    expect(screen.getAllByText('Handed back')).toHaveLength(1);
    const week = screen.getByRole('region', { name: 'Week and month' });
    expect(screen.getAllByText('Money received').filter(node => !week.contains(node))).toHaveLength(2);
  });

  it('keeps the figures Clothes and money does not give', () => {
    render(<BusinessAnalytics store={shop()} />);
    for (const kept of ['Customers served', 'Came back again', 'Average job', 'Waiting to be collected']) {
      expect(screen.getByText(kept)).toBeTruthy();
    }
  });

  it('has one set of range buttons, and they move the story', () => {
    render(<BusinessAnalytics store={shop()} />);
    const card = screen.getByRole('region', { name: 'Clothes and money' });
    expect(within(card).queryByRole('button', { name: 'This week' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'This week' })).toHaveLength(1);
    expect(within(card).getByTestId('flow-story').textContent).toContain('This month');
    fireEvent.click(screen.getByRole('button', { name: 'This week' }));
    expect(within(card).getByTestId('flow-story').textContent).toContain('This week');
  });

  it('opens on its weeks, and lists the days once a tap away', () => {
    render(<BusinessAnalytics store={shop()} />);
    expect(screen.getByRole('heading', { name: 'Week by week' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Day by day' }));
    expect(screen.getByRole('heading', { name: 'Day by day' })).toBeTruthy();
    expect(screen.queryByText(/See the numbers for each/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Overview' })).toBeNull();
  });

  it('offers scans only when there are some', () => {
    render(<BusinessAnalytics store={shop()} />);
    expect(screen.queryByRole('button', { name: 'Scan activity' })).toBeNull();
    cleanup();
    render(<BusinessAnalytics store={shop({ scanEvents: [{ id: 'v', kind: 'qr', created_at: hoursAgo(1) }] })} />);
    expect(screen.getByRole('button', { name: 'Scan activity' })).toBeTruthy();
    expect(screen.getByText('Where the work comes from')).toBeTruthy();
  });
});

describe('another kind of shop', () => {
  it('keeps its page as it was', () => {
    render(<BusinessAnalytics store={shop({ storeType: 'provision', businessType: 'provision' })} />);
    expect(screen.getByText('Customer journey')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Overview' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scan activity' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Clothes and money' })).toBeNull();
  });
});

describe('the money for older work', () => {
  it('is added only when there is some', () => {
    render(<LaundryFlowCard store={shop()} range="30d" />);
    expect(screen.queryByText(/paid for older work/)).toBeNull();
    cleanup();
    const more = shop({ sales: [{ id: 's1', date: hoursAgo(2), total: 9000, profit: 9000, productId: 'x', productName: 'x', quantity: 1, unitPrice: 9000 }] });
    render(<LaundryFlowCard store={more} range="30d" />);
    expect(screen.getAllByText('Money received')[0].nextElementSibling?.textContent).toBe('₦9,000');
    expect(screen.getByText(/paid for older work/)).toBeTruthy();
  });
});

describe('the Flow page', () => {
  const noMoney = (extra: object = {}) => shop({ managerSettings: { enabled: true }, sales: [], pendingPayments: [], ...extra });
  const page = (store: StoreData) => <Manager store={store} onUpdate={() => {}} onNavigate={() => {}} />;
  const open = (tab: string) => fireEvent.click(screen.getByRole('button', { name: tab }));

  it('has no clothes-and-money section on any tab', () => {
    render(page(noMoney()));
    for (const tab of ['Overview', 'Forecasts', 'Analysis']) {
      open(tab);
      expect(screen.queryByRole('region', { name: 'Clothes and money' })).toBeNull();
      expect(screen.queryByText('Next week at this pace')).toBeNull();
    }
    expect(screen.getByText('What sells')).toBeTruthy();
  });

  it('moves the bars when clothes are received, before any money, and colours what is paid', () => {
    const now = new Date().toISOString();
    const key = laundryLocalStorageKey(CODE);
    localStorage.setItem(key, JSON.stringify([record('a', 4000, 0), record('b', 500, 0)].map(item => ({ ...item, createdAt: now }))));
    const view = render(page(noMoney()));
    open('Analysis');
    expect(screen.getByRole('button', { name: /2 bundles, ₦0 paid, ₦0 not paid, ₦4,500 payment unknown/ })).toBeTruthy();

    localStorage.setItem(key, JSON.stringify(['a', 'b', 'c'].map(ref => ({ ...record(ref, 1500, 0), createdAt: now }))));
    view.rerender(page(noMoney()));
    expect(screen.getByRole('button', { name: /3 bundles, ₦0 paid, ₦0 not paid, ₦4,500 payment unknown/ })).toBeTruthy();

    // A payment on one of them turns its share green.
    const paid = { id: 'laundry-a', customerName: 'A', items: [], total: 1500, paid: 1500, balance: 0, createdAt: now, status: 'paid', events: [], saleIds: [] };
    view.rerender(page(noMoney({ pendingPayments: [paid] })));
    expect(screen.getByRole('button', { name: /3 bundles, ₦1,500 paid, ₦0 not paid, ₦3,000 payment unknown/ })).toBeTruthy();
  });
});

it('shows unknown payments separately and hides fees until a charge is recorded',()=>{
  const page=render(<LaundryFlowCard store={shop()} range="all"/>);
  expect(screen.getByText(/Payment unknown · 2 orders · ₦9,500/)).toBeTruthy();
  expect(screen.getByText('Confirmed unpaid').parentElement?.textContent).toContain('₦0');
  expect(screen.queryByText(/Delivery fees|Pickup fees|Total charged/)).toBeNull();
  page.unmount();
  localStorage.setItem(laundryLocalStorageKey(CODE),JSON.stringify([
    {...record('a',4000,1),fulfillment:'delivery',deliveryFee:500}]));
  render(<LaundryFlowCard store={shop()} range="all"/>);
  expect(screen.getByText(/Delivery fees ₦500/).textContent).toContain('Total charged ₦4,000');
  expect(screen.queryByText(/Pickup fees/)).toBeNull();
  expect(screen.getByText('Laundry work').parentElement?.textContent).toContain('₦3,500');
});
