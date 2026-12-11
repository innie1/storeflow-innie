import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LaundryIssuesList, ReportLaundryIssue } from '@/components/laundry/LaundryIssues';
import { readLaundryIssueCache, syncLaundryIssues, type LaundryIssue } from '@/lib/laundry-issues';
import { listBackedUpPhotos, syncLaundryPhotoBatch } from '@/lib/laundry-photo-backup';
import type { LaundryPhoto } from '@/lib/laundry-photos';

const rpc = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ rpcAheadOfTypes: rpc, supabase: { functions: { invoke } } }));
vi.mock('@/components/laundry/IntakeCamera', () => ({ default: () => null }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  rpc.mockReset();
  invoke.mockReset();
});

const order = { clientRef: 'test-order', orderCode: 'A7K52P', customerName: 'Ada', garments: ['Blue shirt', 'Duvet'], noticedAt: 'Drop-off' as const };

it('keeps a worker issue offline, then shows it in the owner’s resolved history', async () => {
  const worker = 'STAFF-TEST-SHOP';
  const owner = 'OWNER-TEST-SHOP';
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  localStorage.setItem('storeflow_staff_session', JSON.stringify({ token: 'worker-token', storeRef: 'TEST-SHOP' }));
  const close = vi.fn();
  render(<ReportLaundryIssue code={worker} order={order} actor="Destiny" onClose={close} />);
  const form = within(screen.getByRole('dialog', { name: 'Report issue' }));
  fireEvent.change(form.getByLabelText('Garment'), { target: { value: 'Blue shirt' } });
  fireEvent.change(form.getByLabelText('What happened?'), { target: { value: 'Small tear at the cuff.' } });
  fireEvent.click(form.getByRole('button', { name: 'Save issue' }));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(readLaundryIssueCache(worker).pending).toHaveLength(1);
  expect(rpc).not.toHaveBeenCalled();
  cleanup();

  let saved: LaundryIssue;
  rpc.mockImplementation(async (_name, args) => {
    if (args.p_action === 'list') return { data: { ok: true, rows: [saved] }, error: null };
    if (args.p_action === 'create') {
      expect(args).toMatchObject({ p_access_code: null, p_token: 'worker-token' });
      saved = { ...args.p_payload, updatedAt: new Date().toISOString() };
    } else {
      expect(args).toMatchObject({ p_access_code: owner, p_token: null });
      saved = { ...saved, ...args.p_payload, updatedAt: new Date().toISOString() };
    }
    return { data: { ok: true, issue: saved }, error: null };
  });
  online.mockReturnValue(true);
  await syncLaundryIssues(worker);
  expect(readLaundryIssueCache(worker).pending).toHaveLength(0);
  await syncLaundryIssues(owner, true);
  const local = readLaundryIssueCache(owner);
  expect(local.issues).toMatchObject([{ note: 'Small tear at the cuff.', by: 'Destiny', noticedAt: 'Drop-off' }]);
  render(<LaundryIssuesList code={owner} issues={local.issues} pendingIds={new Set()} staff={[{ id: 'destiny', name: 'Destiny' }]} canManage onClose={() => {}} />);
  fireEvent.click(screen.getByText('Damage · Blue shirt'));
  fireEvent.click(screen.getByRole('button', { name: 'Resolve issue' }));
  fireEvent.change(screen.getByLabelText('What resolved it?'), { target: { value: 'Customer collected after repair.' } });
  fireEvent.change(screen.getByLabelText('Rewashed'), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('Re-ironed'), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save resolution' }));
  await waitFor(() => expect(readLaundryIssueCache(owner).issues[0]).toMatchObject({ resolution: 'Customer collected after repair.' }));
  await syncLaundryIssues(owner);
  expect(readLaundryIssueCache(owner).pending).toHaveLength(0);
  expect(saved!).toMatchObject({ rewashed: 2, reironed: 1 });
});

it('retries an interrupted photo upload with the same ID and retrieves a private backup for the owner', async () => {
  const photo: LaundryPhoto = { id: 'ph_proof', clientRef: order.clientRef, accessCode: 'STAFF-TEST-SHOP',
    purpose: 'issue', backup: 'waiting', takenAt: new Date().toISOString(), dataUrl: 'data:image/jpeg;base64,cGhvdG8=', bytes: 5 };
  const requests: object[] = [];
  const mark = vi.fn().mockResolvedValue(true);
  expect(await syncLaundryPhotoBatch([photo], async fields => { requests.push(fields); return { ok: false, error: 'service_unavailable' }; }, mark)).toBe(false);
  expect(mark).not.toHaveBeenCalled();
  expect(await syncLaundryPhotoBatch([photo], async fields => { requests.push(fields); return { ok: true }; }, mark)).toBe(true);
  expect(requests[0]).toEqual(requests[1]);
  expect(mark).toHaveBeenCalledWith(photo, 'backed_up');
  invoke.mockResolvedValue({ data: { ok: true, photos: [{ id: 'ph_proof', purpose: 'issue', url: 'https://photos.example/private-token' }] } });
  const result = await listBackedUpPhotos('OWNER-TEST-SHOP', order.clientRef, 'issue', photo.id);
  expect(invoke).toHaveBeenCalledWith('laundry-order-photos', { body: { accessCode: 'OWNER-TEST-SHOP', clientRef: order.clientRef, id: photo.id, purpose: 'issue', action: 'list' } });
  expect(result).toMatchObject({ ok: true, photos: [{ id: photo.id }] });
});
