import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SalesHistory from '@/components/SalesHistory';
import { historyReportFile } from '@/lib/export-data';
import type { StoreData } from '@/types/store';

function fileText(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(file);
  });
}

afterEach(() => {
  cleanup();
  delete (navigator as Partial<Navigator>).share;
  delete (navigator as Partial<Navigator>).canShare;
});

it('shares one report file for the selected period and search in a test shop', async () => {
  const share = vi.fn().mockResolvedValue(undefined);
  const canShare = vi.fn().mockReturnValue(true);
  Object.defineProperty(navigator, 'share', { configurable: true, value: share });
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: canShare });
  const shop = {
    storeName: 'Report test shop', accessCode: 'DO-NOT-INCLUDE', storeType: 'laundry', products: [], sales: [],
    expenses: [
      { id: 'today', amount: 500, category: 'Consumables', date: new Date().toISOString(), note: 'Nylon today' },
      { id: 'older', amount: 200, category: 'Utilities', date: '2020-01-01T12:00:00Z', note: 'Old water' },
      { id: 'other', amount: 300, category: 'Transport', date: new Date().toISOString(), note: 'Trip today' },
    ],
  } as StoreData;
  render(<SalesHistory store={shop} currentUser={{ role: 'owner' }} onUpdate={() => {}} />);
  const toolbar = screen.getByRole('button', { name: 'Share report' }).parentElement!;
  const top = within(toolbar);
  fireEvent.change(top.getByRole('combobox', { name: 'Report period' }), { target: { value: 'today' } });
  fireEvent.change(top.getByRole('textbox', { name: 'Search records' }), { target: { value: 'Nylon' } });
  fireEvent.click(top.getByRole('button', { name: 'Share report' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Share report' }));
  expect(dialog.getByRole('radio', { name: 'PDF' })).toBeChecked();
  fireEvent.click(dialog.getByRole('radio', { name: 'Excel (.csv)' }));
  await act(async () => fireEvent.click(dialog.getByRole('button', { name: 'Share file' })));
  expect(share).toHaveBeenCalledTimes(1);
  const file: File = share.mock.calls[0][0].files[0];
  expect(file.name).toMatch(/\.csv$/);
  const csv = await fileText(file);
  expect(csv).toContain('Nylon');
  expect(csv).toContain('-500');
  expect(csv).not.toMatch(/Old water|Trip today|DO-NOT-INCLUDE/);
});

it('builds a PDF and keeps spreadsheet formulas as plain text', async () => {
  const rows = [{ date: new Date().toISOString(), type: 'Payment', title: '=1+1', amount: 100 }];
  const pdf = historyReportFile('Test shop', 'Today', rows, 'pdf');
  expect(pdf.type).toBe('application/pdf');
  expect(await fileText(pdf.slice(0, 5))).toBe('%PDF-');
  const csv = await fileText(historyReportFile('Test shop', 'Today', rows, 'excel'));
  expect(csv).toContain("'=1+1");
});
