import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { StoreData } from '@/types/store';
import MeterNumber from '@/components/MeterNumber';

afterEach(cleanup);
const shop = (over: Partial<StoreData> = {}) => ({ storeName: 'Wash', accessCode: 'M1', profile: {}, ...over }) as unknown as StoreData;

it('lets the owner save the meter number beside a light buy', () => {
  const onUpdate = vi.fn();
  render(<MeterNumber store={shop()} category="Utilities" note="Light bill" onUpdate={onUpdate} />);
  fireEvent.change(screen.getByLabelText('Meter number'), { target: { value: ' 0123  4567 8901 ' } });
  fireEvent.click(screen.getByText('Save meter number'));
  expect(onUpdate.mock.calls[0][0].profile.meterNumber).toBe('0123 4567 8901');
});

it('shows it to copy on a light buy, never on fuel or other costs', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  const store = shop({ profile: { meterNumber: '0123 4567 8901' } as any });
  const { rerender } = render(<MeterNumber store={store} category="Utilities" note="Fuel × 2 Litres" />);
  expect(screen.queryByText('Meter number')).toBeNull();
  rerender(<MeterNumber store={store} category="Consumables" note="Soap" />);
  expect(screen.queryByText('Meter number')).toBeNull();
  rerender(<MeterNumber store={{ ...store, staffDevice: { id: 'd' } } as any} category="Utilities" note="Light bill" onUpdate={vi.fn()} />);
  expect(screen.getByText('0123 4567 8901')).toBeTruthy();
  expect(screen.queryByText('Change')).toBeNull(); // a worker's phone only shows it
  fireEvent.click(screen.getByText('Copy'));
  expect(writeText).toHaveBeenCalledWith('012345678901');
});
