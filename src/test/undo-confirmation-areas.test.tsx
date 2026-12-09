import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import FlowChat from '@/components/FlowChat';
import AnalysisTab from '@/components/manager/AnalysisTab';
import type { ManagerState } from '@/components/manager/useManager';
import type { StoreData } from '@/types/store';

const shop = {
  accessCode: 'UNDOAREAS', storeName: 'Undo test shop', storeType: 'retail',
  createdAt: new Date().toISOString(), products: [], sales: [], expenses: [], investments: [], restocks: [], customers: [],
} as unknown as StoreData;

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

it('asks for confirmation before undoing an automatic price change', () => {
  const date = new Date().toISOString();
  const store = {
    ...shop,
    products: [{ id: 'p1', name: 'Sample soap', costPrice: 300, sellingPrice: 700, quantity: 4 }],
    autoPriceLog: [{ id: 'price-1', productId: 'p1', productName: 'Sample soap', oldPrice: 500, newPrice: 700, costPrice: 300, date }],
  } as StoreData;
  const onUpdate = vi.fn();
  const state = { store, onUpdate, settings: { autoApplyPrices: true }, insights: [] } as unknown as ManagerState;
  render(<AnalysisTab s={state} />);
  const undo = screen.getByRole('button', { name: 'Undo' });
  fireEvent.click(undo);
  let sheet = within(screen.getByRole('dialog', { name: 'Undo price change?' }));
  expect(sheet.getByText('Sample soap will return to ₦500.')).toBeVisible();
  fireEvent.click(sheet.getByRole('button', { name: 'Cancel' }));
  expect(onUpdate).not.toHaveBeenCalled();
  fireEvent.click(undo);
  sheet = within(screen.getByRole('dialog', { name: 'Undo price change?' }));
  fireEvent.click(sheet.getByRole('button', { name: 'Confirm undo' }));
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
    products: [expect.objectContaining({ sellingPrice: 500 })],
  }));
});

it('asks before Flow runs a typed undo', async () => {
  const scrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: () => {} });
  try {
    const onUpdate = vi.fn();
    function TestShop() {
      const [store, setStore] = useState(shop);
      return <FlowChat store={store} onClose={() => {}} onNavigate={() => {}} onUpdate={next => { onUpdate(next); setStore(next); }} />;
    }
    render(<TestShop />);
    const ask = (text: string) => {
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: text } });
      fireEvent.keyDown(input, { key: 'Enter' });
    };
    ask('record expense 500 for nylon');
    fireEvent.click(await screen.findByRole('button', { name: /^Confirm$/ }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate.mock.calls[0][0].expenses[0].amount).toBe(500);

    ask('undo');
    let sheet = within(screen.getByRole('dialog', { name: 'Undo Flow’s last change?' }));
    fireEvent.click(sheet.getByRole('button', { name: 'Cancel' }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    ask('undo');
    sheet = within(screen.getByRole('dialog', { name: 'Undo Flow’s last change?' }));
    await act(async () => fireEvent.click(sheet.getByRole('button', { name: 'Confirm undo' })));
    expect(onUpdate).toHaveBeenCalledTimes(2);
    expect(onUpdate.mock.calls[1][0].expenses).toHaveLength(0);
  } finally {
    if (scrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', scrollTo);
    else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo;
  }
});
