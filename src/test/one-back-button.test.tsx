import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PinnedBack } from '@/components/BackButton';
import ShopAudit from '@/components/ShopAudit';
import Academy from '@/components/Academy';
import StoreAccess from '@/components/StoreAccess';
import { usePageBack, useStepBack } from '@/hooks/use-page-back';

afterEach(cleanup);

/** The owner asked for one back button, the same all over the app, and pinned. */
function Page({ step, leave }: { step: (() => void) | null; leave: () => void }) {
  const stepBack = useStepBack();
  return <><PinnedBack onClick={() => (stepBack || leave)()} /><Inside step={step} /></>;
}
function Inside({ step }: { step: (() => void) | null }) {
  usePageBack(step);
  return null;
}

describe('one Back button', () => {
  it('goes one step back inside a page, and leaves the page when there is no step', () => {
    const step = vi.fn(), leave = vi.fn();
    const { rerender } = render(<Page step={step} leave={leave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect([step.mock.calls.length, leave.mock.calls.length]).toEqual([1, 0]);
    rerender(<Page step={null} leave={leave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect([step.mock.calls.length, leave.mock.calls.length]).toEqual([1, 1]);
  });

  const Pinned = ({ leave }: { leave: () => void }) => {
    const stepBack = useStepBack();
    return <PinnedBack onClick={() => (stepBack || leave)()} label="Pinned back" />;
  };
  const pinned = () => fireEvent.click(screen.getByRole('button', { name: 'Pinned back' }));
  const shop = { accessCode: 'TSTBCK', storeName: 'Test shop', storeType: 'provision', category: 'retail', products: [], sales: [], expenses: [], customers: [], pendingPayments: [], staffMembers: [], managerSettings: {} } as any;

  it('steps back through an audit, then leaves the page', () => {
    const leave = vi.fn();
    render(<><Pinned leave={leave} /><ShopAudit store={shop} onUpdate={() => {}} currentUser={{ role: 'owner', name: 'Owner' }} /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Start audit' }));
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(screen.getByText(/^Step 2 of/)).toBeTruthy();
    pinned();
    expect(screen.getByText(/^Step 1 of/)).toBeTruthy();
    expect(leave).not.toHaveBeenCalled();
    pinned();
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('goes from a lesson to the lessons, with no second Back', () => {
    const leave = vi.fn();
    render(<><Pinned leave={leave} /><Academy store={shop} onUpdate={() => {}} /></>);
    fireEvent.click(screen.getAllByRole('button').find(button => button.className.includes('bg-yellow-500'))!);
    expect(screen.queryByText('Flow Academy')).toBeNull();
    expect(screen.getAllByRole('button', { name: /back/i })).toHaveLength(1);
    pinned();
    expect(screen.getByText('Flow Academy')).toBeTruthy();
    expect(leave).not.toHaveBeenCalled();
  });

  it('is the only Back on each sign-in step, and none on the first screen', () => {
    render(<StoreAccess onStoreLoaded={() => {}} />);
    const backs = () => screen.queryAllByRole('button', { name: /back/i });
    expect(backs()).toHaveLength(0);
    fireEvent.click(screen.getByText('Access Existing Store'));
    fireEvent.click(screen.getByText('The code your store was created with'));
    expect(screen.getByPlaceholderText('Enter 6-character code')).toBeTruthy();
    expect(backs()).toHaveLength(1);
    fireEvent.click(backs()[0]);
    expect(screen.getByText('How do you want to sign in?')).toBeTruthy();
    fireEvent.click(backs()[0]);
    expect(screen.getByText('Create New Store')).toBeTruthy();
    expect(backs()).toHaveLength(0);
  });

  it('walks back through making a shop one question at a time', () => {
    render(<StoreAccess onStoreLoaded={() => {}} />);
    const back = () => fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByText('Create New Store'));
    fireEvent.click(screen.getByText('Fastest way in, works on this device'));
    fireEvent.change(screen.getByPlaceholderText('e.g. Blessed Nnamdi Store'), { target: { value: 'Test shop' } });
    fireEvent.click(screen.getByText('Continue'));
    expect(screen.getByText(/What kind of business is Test shop/)).toBeTruthy();
    back();
    expect((screen.getByPlaceholderText('e.g. Blessed Nnamdi Store') as HTMLInputElement).value).toBe('Test shop');
    back();
    expect(screen.getByText('How do you want to set this up?')).toBeTruthy();
  });

  it('every page uses the shared button instead of drawing its own', () => {
    const files = ['src/pages/Index.tsx', 'src/components/Academy.tsx', 'src/components/analytics/BusinessAnalytics.tsx',
      'src/components/customers/CustomerSheet.tsx', 'src/components/laundry/RecordWork.tsx', 'src/components/staff/WorkerReportSheet.tsx',
      'src/components/staff/JoinStore.tsx', 'src/components/StoreAccess.tsx',
      ...readdirSync('src/components/store-access').filter(name => name.endsWith('.tsx')).map(name => `src/components/store-access/${name}`)];
    for (const file of files) expect(readFileSync(file, 'utf8'), file).not.toMatch(/← Back|<ArrowLeft|<ChevronLeft/);
  });
});
