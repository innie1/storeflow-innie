/**
 * New jobs a worker's phone has not yet got to the cloud, kept where the
 * service worker can reach them.
 *
 * A job is saved on the phone first and sent from the page. When the worker
 * shares the ticket on WhatsApp, locks the phone or closes the app straight
 * after saving, the page is frozen before the send goes - and nothing went
 * until somebody opened the app again, an hour later or the next morning. The
 * service worker is woken by the phone itself once there is a connection, app
 * open or not, so each job waiting here is also sent from there.
 *
 * Only a worker's phone: its sends carry the worker's pass, which a service
 * worker can present. The shop's own phone signs in as the owner, a sign-in
 * the service worker does not have.
 *
 * The cloud keeps one job per client reference, so the page and the service
 * worker both sending the same job leaves one job.
 *
 * Shared by the page and the service worker: nothing here may touch the DOM
 * or localStorage.
 */

export const LAUNDRY_OUTBOX_SYNC_TAG = 'laundry-outbox';

const DB_NAME = 'storeflow-laundry-outbox';
const STORE = 'sends';

export interface OutboxSend {
  /** The cloud call, always one of the worker's own. */
  rpc: 'staff_laundry_walkin';
  args: Record<string, unknown>;
  at: string;
}

function openOutbox(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openOutbox().then(db => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = work(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  }));
}

const available = () => typeof indexedDB !== 'undefined';

export function outboxKey(code: string, clientRef: string): string {
  return `${code}:${clientRef}`;
}

/** Keeps (or refreshes) a job to be sent. Never throws: the page sends it anyway. */
export async function keepInOutbox(key: string, send: OutboxSend): Promise<void> {
  if (!available()) return;
  try { await run('readwrite', store => store.put(send, key)); } catch { /* the page still sends it */ }
}

/** The cloud has answered for this job: nothing left for the service worker to do. */
export async function dropFromOutbox(key: string): Promise<void> {
  if (!available()) return;
  try { await run('readwrite', store => store.delete(key)); } catch { /* sent again later; the cloud keeps one */ }
}

export async function readOutbox(): Promise<{ key: string; send: OutboxSend }[]> {
  if (!available()) return [];
  const [keys, values] = await Promise.all([
    run('readonly', store => store.getAllKeys()),
    run('readonly', store => store.getAll()),
  ]);
  return keys.map((key, i) => ({ key: String(key), send: values[i] as OutboxSend }));
}

/**
 * Asks the phone to wake the service worker once there is a connection.
 * Chrome on Android does this; elsewhere it quietly does nothing and the page
 * sends the job the next time the app is open.
 */
export async function askForBackgroundSend(): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const registration = await navigator.serviceWorker.ready;
    const sync = (registration as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }).sync;
    if (sync) await sync.register(LAUNDRY_OUTBOX_SYNC_TAG);
  } catch { /* not supported or not allowed: the page sends it next time */ }
}

/**
 * Sends every waiting job. Runs in the service worker.
 *
 * Rejects while any job could not reach the cloud, so the phone tries again
 * later. A job the cloud answered - yes or no - leaves the outbox: a refusal
 * is the page's to show the next time the app is open.
 */
export async function sendOutbox(
  cloudUrl: string,
  publicKey: string,
  fetcher: typeof fetch = fetch,
  outbox: { read: typeof readOutbox; drop: typeof dropFromOutbox } = { read: readOutbox, drop: dropFromOutbox },
): Promise<void> {
  const waiting = await outbox.read();
  let unreached = 0;
  for (const { key, send } of waiting) {
    try {
      const response = await fetcher(`${cloudUrl}/rest/v1/rpc/${send.rpc}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: publicKey, Authorization: `Bearer ${publicKey}` },
        body: JSON.stringify(send.args),
      });
      if (response.status >= 500 || response.status === 429) { unreached += 1; continue; }
      await outbox.drop(key);
    } catch {
      unreached += 1;
    }
  }
  if (unreached) throw new Error(`${unreached} laundry job(s) still waiting for a connection`);
}
