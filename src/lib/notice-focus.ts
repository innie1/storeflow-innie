import { useEffect, useState } from 'react';
import type { FlowNotification } from '@/types/store';

/*
 * A tapped notification lands on the thing it is about.
 *
 * Tapping "Profit changed a bundle's service" opened Laundry Records on the
 * whole book, with nothing to say which bundle or what had changed. Now the
 * tap carries a focus: the screen it opens finds that one item, rings it,
 * and a strip at the top repeats what changed, who did it and when.
 *
 * The key comes from the notice's own id, so notices already sitting in a
 * shop's bell work too, not only new ones.
 */
export interface NoticeFocus {
  /** "job:<clientRef>", "order:<number>", "product:<id>", "expense:<id>", "device:<id>" or "price-change:<id>". */
  key: string;
  tab: string;
  title: string;
  detail: string;
  date: string;
}

const strip = (id: string, prefix: string) => id.startsWith(prefix) ? id.slice(prefix.length) : null;

/** What a notice points at, or null when it is about the shop as a whole. */
export function noticeFocusKey(n: Pick<FlowNotification, 'id' | 'actionTab' | 'actionParam' | 'text'>): string | null {
  const id = String(n.id || '');
  if (n.actionParam?.startsWith('product:')) return n.actionParam;
  if (n.actionTab === 'laundry-records') {
    const ref = id.match(/^(?:service|customer)-change-(.+)-\d+$/)?.[1] || strip(id, 'price-cut-');
    return ref ? `job:${ref}` : null;
  }
  if (n.actionTab === 'inventory') {
    const ref = strip(id, 'service-change-');
    return ref ? `price-change:${ref}` : null;
  }
  if (n.actionTab === 'expenses') {
    const ref = strip(id, 'staff-expense-');
    return ref ? `expense:${ref}` : null;
  }
  if (n.actionTab === 'staff') {
    const ref = strip(id, 'device-request-');
    return ref ? `device:${ref}` : null;
  }
  if (n.actionTab === 'orders') {
    // The bell's order notices are written by the database as "… placed order #SF1234."
    const number = String(n.text || '').match(/#([A-Za-z0-9-]+)/)?.[1];
    return number ? `order:${number}` : null;
  }
  return null;
}

const EVENT = 'storeflow:notice-focus';
let current: NoticeFocus | null = null;

export function setNoticeFocus(focus: NoticeFocus | null): void {
  current = focus;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

export function focusFromNotice(n: FlowNotification): NoticeFocus | null {
  const key = noticeFocusKey(n);
  if (!key || !n.actionTab) return null;
  return { key, tab: n.actionTab, title: n.title || 'Notification', detail: n.description || n.text || '', date: n.date };
}

export function useNoticeFocus(): NoticeFocus | null {
  const [focus, setFocus] = useState(current);
  useEffect(() => {
    const sync = () => setFocus(current);
    window.addEventListener(EVENT, sync);
    sync();
    return () => window.removeEventListener(EVENT, sync);
  }, []);
  return focus;
}

/**
 * Rings the item marked data-focus={key} and scrolls to it. Lists load after
 * the screen does, so it keeps looking for a few seconds before giving up.
 */
export function ringFocusedItem(key: string, timeoutMs = 4000): () => void {
  const started = Date.now();
  let looking = 0;
  const look = () => {
    const el = document.querySelector<HTMLElement>(`[data-focus="${key.replace(/"/g, '')}"]`);
    if (el) {
      el.setAttribute('data-notice-focused', 'true');
      el.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => el.removeAttribute('data-notice-focused'), 8000);
      return;
    }
    if (Date.now() - started < timeoutMs) looking = window.setTimeout(look, 200);
  };
  look();
  return () => window.clearTimeout(looking);
}
