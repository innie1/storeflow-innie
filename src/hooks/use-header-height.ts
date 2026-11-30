import { useEffect, useState } from 'react';

/**
 * How tall the app's top bar is on this phone, so a bar pinned under it
 * (the Back button) sits right below it while the page scrolls.
 */
export function useHeaderHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const header = document.querySelector('header');
    const measure = () => setHeight(Math.round(header?.getBoundingClientRect().height || 0));
    measure();
    const watch = typeof ResizeObserver !== 'undefined' && header ? new ResizeObserver(measure) : null;
    if (watch && header) watch.observe(header);
    window.addEventListener('resize', measure);
    return () => { watch?.disconnect(); window.removeEventListener('resize', measure); };
  }, []);
  return height;
}
