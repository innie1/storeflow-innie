import { useEffect, useRef, useSyncExternalStore } from 'react';

/**
 * One Back button for a page with steps inside it.
 *
 * The Back pinned at the top of every page leaves the page. A page showing
 * something opened from itself - an old audit, a lesson - had a second Back
 * of its own under that one, looking different and scrolling away. The page
 * now says what one step back is, and the pinned Back does that instead.
 */
type Step = { back: () => void };

let steps: Step[] = [];
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** While `back` is given, the pinned Back button calls it. */
export function usePageBack(back: (() => void) | null) {
  const latest = useRef(back);
  latest.current = back;
  const active = !!back;
  useEffect(() => {
    if (!active) return;
    const step: Step = { back: () => latest.current?.() };
    steps = [...steps, step];
    changed();
    return () => { steps = steps.filter(other => other !== step); changed(); };
  }, [active]);
}

/** One step back inside the page on screen, or null when Back leaves it. */
export function useStepBack(): (() => void) | null {
  return useSyncExternalStore(subscribe, () => steps[steps.length - 1] || null)?.back || null;
}
