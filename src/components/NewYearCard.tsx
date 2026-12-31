import { useState } from 'react';
import { X } from 'lucide-react';

/**
 * A New Year 2027 greeting for owners and workers alike, on the dashboard for
 * one week. Lagos has no daylight saving (always UTC+1), so the window is two
 * fixed instants: midnight Jan 1 to the end of Jan 7, Lagos time. It hides by
 * itself after that, and anyone can close it sooner on their own phone.
 */

const START = Date.UTC(2026, 11, 31, 23, 0, 0); // Jan 1 2027, 00:00 Lagos
const END = Date.UTC(2027, 0, 7, 23, 0, 0);     // Jan 8 2027, 00:00 Lagos
const CLOSED_KEY = 'storeflow_newyear_2027_closed';

export function newYearShowing(now: number = Date.now()): boolean {
  return now >= START && now < END;
}

export default function NewYearCard() {
  const [closed, setClosed] = useState(() => {
    try { return localStorage.getItem(CLOSED_KEY) === '1'; } catch { return false; }
  });
  if (closed || !newYearShowing()) return null;

  const close = () => {
    try { localStorage.setItem(CLOSED_KEY, '1'); } catch { /* private mode */ }
    setClosed(true);
  };

  return (
    <section
      aria-label="Happy New Year 2027"
      className="relative rounded-xl border border-primary/40 bg-card px-4 py-3 pr-10"
    >
      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-primary">Happy New Year</p>
      <p className="mt-0.5 font-serif text-3xl leading-none text-foreground">2027</p>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Thank you for every customer you served this year. Here's to a busy, blessed 2027.
      </p>
      <p className="mt-1 text-xs text-muted-foreground/80">From all of us at INNIE GROUP</p>
      <button
        type="button"
        onClick={close}
        aria-label="Close New Year message"
        className="absolute right-2 top-2 rounded-md p-1.5 text-muted-foreground hover:text-foreground"
      >
        <X className="h-4 w-4" />
      </button>
    </section>
  );
}
