import { useEffect } from 'react';
import { X } from 'lucide-react';
import { ringFocusedItem, setNoticeFocus, useNoticeFocus } from '@/lib/notice-focus';
import { describeWhen } from '@/lib/notification-time';

/** What the tapped notification said, on the screen it opened, with the item it is about ringed. */
export default function NoticeFocusBanner({ tab }: { tab: string }) {
  const focus = useNoticeFocus();
  const here = focus && focus.tab === tab ? focus : null;

  // Leaving the screen is done with it.
  useEffect(() => { if (focus && focus.tab !== tab) setNoticeFocus(null); }, [tab, focus]);
  useEffect(() => (here ? ringFocusedItem(here.key) : undefined), [here?.key]);

  if (!here) return null;
  return (
    <div role="status" className="flex items-start gap-3 rounded-2xl border border-primary/40 bg-primary/10 p-3" data-notice-banner>
      <div className="flex-1 min-w-0">
        <p className="text-[10px] uppercase font-black tracking-wider text-primary">From your notification · {describeWhen(here.date)}</p>
        <p className="text-sm font-bold text-foreground mt-0.5">{here.title}</p>
        {here.detail && <p className="text-xs text-foreground/80 mt-0.5">{here.detail}</p>}
      </div>
      <button type="button" onClick={() => setNoticeFocus(null)} aria-label="Close" className="shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-muted-foreground hover:bg-surface-2">
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
