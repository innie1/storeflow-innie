import { useEffect, useState } from 'react';
import { CloudUpload, WifiOff } from 'lucide-react';
import { getLocalLaundryRecords, LAUNDRY_LOCAL_CHANGED_EVENT, LAUNDRY_SYNC_CHANGED_EVENT } from '@/lib/laundry-offline';
import { isWorkerCode } from '@/lib/staff-session';

/** Jobs taken in on this phone that the cloud - and so the owner - has not got yet. */
export function countUnsentJobs(accessCode: string): number {
  return getLocalLaundryRecords(accessCode).filter(record => record.syncStatus !== 'synced').length;
}

/**
 * "2 not sent", small, beside the date in the top bar of a worker's phone.
 *
 * A worker's job sat on the phone for over an hour once and nobody could tell.
 * The owner asked for a tiny notice, not a box or a button: the phone sends on
 * its own, so there is nothing for the worker to press. It shows only while
 * something is waiting and goes away when the last job has gone.
 */
export default function UnsentJobsTag({ accessCode }: { accessCode?: string }) {
  const code = String(accessCode || '').trim();
  const watching = isWorkerCode(code);
  const [count, setCount] = useState(() => (watching ? countUnsentJobs(code) : 0));
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);

  useEffect(() => {
    if (!watching) { setCount(0); return; }
    const recount = () => setCount(countUnsentJobs(code));
    const onlineNow = () => setOnline(navigator.onLine !== false);
    recount();
    const events = [LAUNDRY_LOCAL_CHANGED_EVENT, LAUNDRY_SYNC_CHANGED_EVENT, 'storage'];
    events.forEach(name => window.addEventListener(name, recount));
    window.addEventListener('online', onlineNow);
    window.addEventListener('offline', onlineNow);
    const timer = window.setInterval(recount, 15000);
    return () => {
      events.forEach(name => window.removeEventListener(name, recount));
      window.removeEventListener('online', onlineNow);
      window.removeEventListener('offline', onlineNow);
      window.clearInterval(timer);
    };
  }, [code, watching]);

  if (!watching || count === 0) return null;
  const Icon = online ? CloudUpload : WifiOff;
  return (
    <span
      role="status"
      title={online ? 'Sending to the owner' : 'No internet. They will send on their own when it is back.'}
      className="ml-1.5 inline-flex items-center gap-0.5 rounded-full bg-warning/15 text-warning px-1.5 py-px text-[10px] font-semibold leading-tight whitespace-nowrap align-middle"
    >
      <Icon className="w-3 h-3" aria-hidden="true" />
      {count} not sent
    </span>
  );
}
