import { rpcAheadOfTypes } from '@/integrations/supabase/client';
import { laundryEvidenceCredentials } from '@/lib/laundry-evidence-access';
import { shopStorage } from '@/lib/shop-storage';

export const ISSUE_TYPES = ['Damage', 'Missing item', 'Extra item', 'Cleaning quality', 'Other'] as const;
export const ISSUE_STAGES = ['Drop-off', 'During work', 'At handover', 'After handover'] as const;
export const LAUNDRY_ISSUES_CHANGED = 'storeflow:laundry-issues-changed';

export interface LaundryIssue {
  id: string;
  clientRef: string;
  orderCode: string;
  customerName: string;
  type: typeof ISSUE_TYPES[number];
  noticedAt: typeof ISSUE_STAGES[number];
  garment?: string;
  note: string;
  photoId?: string;
  createdAt: string;
  by: string;
  updatedAt?: string;
  assigneeId?: string;
  assigneeName?: string;
  followUp?: string;
  /** Who set the follow-up. */
  followUpBy?: string;
  resolution?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  rewashed?: number;
  reironed?: number;
}
export function periodIssueActivity(issues: LaundryIssue[], from: number, to: number) {
  const inPeriod = (stamp: string) => Date.parse(stamp) >= from && Date.parse(stamp) < to;
  const orders = new Map<string, LaundryIssue[]>();
  let rewashed = 0;
  let reironed = 0;
  for (const issue of issues) {
    if (inPeriod(issue.createdAt)) {
      const entries = orders.get(issue.clientRef) || [];
      entries.push(issue);
      orders.set(issue.clientRef, entries);
    }
    if (issue.resolvedAt && inPeriod(issue.resolvedAt)) {
      rewashed += issue.rewashed || 0;
      reironed += issue.reironed || 0;
    }
  }
  return { orders, rewashed, reironed };
}

type IssueAction = 'create' | 'assign' | 'resolve';
interface Change {
  key: string;
  action: IssueAction;
  issue: LaundryIssue;
}
interface IssueCache {
  issues: LaundryIssue[];
  pending: Change[];
  cursor?: { since?: string; after?: string };
  syncError?: string;
}

const storageKey = (code: string) => 'storeflow_laundry_issues_' + code.trim().toUpperCase();
const inFlight = new Map<string, Promise<void>>();
const writes = new Map<string, Promise<void>>();

export function readLaundryIssueCache(code: string): IssueCache {
  try {
    const item = JSON.parse(shopStorage.getItem(storageKey(code)) || '{}');
    return { issues: [], pending: [], ...item };
  } catch {
    return { issues: [], pending: [] };
  }
}

async function updateCache(code: string, update: (state: IssueCache) => IssueCache) {
  const key = storageKey(code);
  const previous = writes.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    await shopStorage.setItemDurably(key, JSON.stringify(update(readLaundryIssueCache(code))));
    window.dispatchEvent(new CustomEvent(LAUNDRY_ISSUES_CHANGED, { detail: code }));
  });
  writes.set(key, next);
  try { await next; } finally { if (writes.get(key) === next) writes.delete(key); }
}

export async function queueLaundryIssue(code: string, action: IssueAction, issue: LaundryIssue) {
  await updateCache(code, current => ({
    ...current,
    issues: [...current.issues.filter(item => item.id !== issue.id), issue],
    pending: [...current.pending, { key: crypto.randomUUID(), action, issue }],
    syncError: undefined,
  }));
  void syncLaundryIssues(code).catch(() => {});
}

interface IssueReply {
  ok: boolean;
  error?: string;
  issue?: LaundryIssue;
  rows?: LaundryIssue[];
}

async function sendIssue(code: string, action: IssueAction | 'list', payload: object): Promise<IssueReply> {
  const credentials = laundryEvidenceCredentials(code);
  if (!credentials) return { ok: false, error: 'not_allowed' };
  const { data, error } = await rpcAheadOfTypes('laundry_issues_rpc', {
    p_action: action, p_payload: payload, p_access_code: credentials.accessCode || null,
    p_token: credentials.token || null, p_device_key: credentials.deviceKey || null,
  });
  if (error) return { ok: false, error: 'service_unavailable' };
  return (data as IssueReply | null) || { ok: false, error: 'service_unavailable' };
}

export function syncLaundryIssues(code: string, refresh = false): Promise<void> {
  if (!code || typeof navigator === 'undefined' || !navigator.onLine) return Promise.resolve();
  const key = storageKey(code);
  const existing = inFlight.get(key);
  if (existing) return refresh ? existing.then(() => syncLaundryIssues(code, true)) : existing;
  const job = (async () => {
    const changes = readLaundryIssueCache(code).pending;
    let failure: string | undefined;
    const waiting = new Set<string>();
    for (const change of changes) {
      if (waiting.has(change.issue.id)) continue;
      const result = await sendIssue(code, change.action, change.issue);
      if (!result.ok || !result.issue) {
        failure ||= result.error || 'service_unavailable';
        waiting.add(change.issue.id);
        if (['not_allowed', 'service_unavailable'].includes(result.error || 'service_unavailable')) break;
        continue;
      }
      await updateCache(code, current => {
        const pending = current.pending.filter(item => item.key !== change.key);
        const issues = pending.some(item => item.issue.id === change.issue.id)
          ? current.issues : [...current.issues.filter(item => item.id !== change.issue.id), result.issue as LaundryIssue];
        return { ...current, pending, issues };
      });
    }
    if (failure !== readLaundryIssueCache(code).syncError) {
      await updateCache(code, current => ({ ...current, syncError: failure }));
    }
    if (!refresh) return;

    let cursor = readLaundryIssueCache(code).cursor || {};
    for (;;) {
      const reply = await sendIssue(code, 'list', cursor);
      if (!reply.ok || !Array.isArray(reply.rows) || !reply.rows.length) return;
      const rows = reply.rows;
      const last = rows[rows.length - 1];
      cursor = { since: last.updatedAt, after: last.id };
      await updateCache(code, current => {
        const pending = new Set(current.pending.map(item => item.issue.id));
        const issues = new Map(current.issues.map(item => [item.id, item]));
        for (const row of rows) if (!pending.has(row.id)) issues.set(row.id, row);
        return { ...current, issues: [...issues.values()], cursor };
      });
      if (rows.length < 100) return;
    }
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
}
