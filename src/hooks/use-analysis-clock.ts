import { useEffect, useReducer } from 'react';

/** Refresh at the next calendar minute (including midnight) and immediately on return. */
export function useAnalysisClock(fixed?: number) {
  const [, refresh] = useReducer((tick: number) => tick + 1, 0);
  useEffect(() => {
    if (fixed !== undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(() => { refresh(); schedule(); }, 60000 - Date.now() % 60000);
    }
    function resume() {
      if (!document.hidden) { refresh(); schedule(); }
    }
    schedule();
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [fixed]);
  return fixed ?? Date.now();
}
