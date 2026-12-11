import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import LaundryActivity from '@/components/laundry/LaundryActivity';
import { piecesHandedBack, type PeriodBundle } from '@/lib/period-report';
import { queueLaundryIssue, type LaundryIssue } from '@/lib/laundry-issues';

const first = Date.parse('2026-11-23T00:00:00Z');
const second = Date.parse('2026-11-30T00:00:00Z');
const end = Date.parse('2026-12-07T00:00:00Z');
const visit = { id: 'first', at: new Date(second - 1).toISOString(), lines: [{ garment: 'Duvet', quantity: 1 }] };
const bundle: PeriodBundle = { clientRef: 'duvets', pieceCount: 2, createdAt: '2026-11-23', pickups: [visit, visit],
  workflowStage: 'collected', stageUpdatedAt: new Date(second).toISOString() };
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

it('counts one duvet each week, even after a retry or a final pickup with its own lines', () => {
  expect(piecesHandedBack([bundle], first, second).pieces).toBe(1);
  expect(piecesHandedBack([bundle], second, end).pieces).toBe(1);
  const complete = { ...bundle, pickups: [visit, { ...visit, id: 'last', at: bundle.stageUpdatedAt! }] };
  expect(piecesHandedBack([complete], second, end).pieces).toBe(1);
  expect(piecesHandedBack([{ ...bundle, pickups: [] }], second, end).pieces).toBe(2);
  expect(piecesHandedBack([{ ...bundle, pickups: [], pieceCount: undefined }], second, end)).toEqual({ pieces: 0, unknown: 1 });
});

it('opens affected orders once and counts each repeat operation in the resolution week', async () => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const code = 'ACTIVITY-TEST';
  const issue: LaundryIssue = { id: 'i1', clientRef: 'duvets', orderCode: 'A104', customerName: 'Test', type: 'Cleaning quality',
    noticedAt: 'During work', note: 'Stain', by: 'Test worker', createdAt: visit.at };
  await queueLaundryIssue(code, 'create', issue);
  await queueLaundryIssue(code, 'create', { ...issue, id: 'i2', type: 'Damage' });
  await queueLaundryIssue(code, 'resolve', { ...issue, resolvedAt: bundle.stageUpdatedAt, rewashed: 2, reironed: 1 });
  const props = { code, bundles: [bundle], dates: 'Test week', from: first, to: second };
  const page = render(<LaundryActivity {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Orders with issues 1' }));
  const sheet = within(screen.getByRole('dialog'));
  expect(sheet.getAllByText('Order A104')).toHaveLength(1);
  expect(sheet.getByText(/Damage.*Open/)).toBeTruthy();
  expect(sheet.getByText(/Cleaning quality.*Resolved/)).toBeTruthy();
  fireEvent.click(sheet.getByRole('button', { name: 'Close orders with issues' }));
  expect(screen.getByText('0 rewashed · 0 re-ironed')).toBeTruthy();
  page.rerender(<LaundryActivity {...props} from={second} to={end} />);
  expect(screen.getByText('2 rewashed · 1 re-ironed')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Orders with issues 0' })).toBeTruthy();
});
