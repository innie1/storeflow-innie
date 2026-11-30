import { useRef } from 'react';

/**
 * The little bar at the top of a sheet that slides up from the bottom.
 * Pull it down and the sheet follows the finger; let go far enough down, or
 * with a quick flick, and the sheet closes. Let go early and it springs back.
 *
 * The sheet is the element the bar sits in (its parent), unless that is only
 * a row: then the nearest `data-sheet` above it.
 */
export default function SheetHandle({ onClose, className = 'flex justify-center pt-3 pb-1 shrink-0' }: { onClose: () => void; className?: string }) {
  const drag = useRef<{ y: number; at: number; sheet: HTMLElement; id: number } | null>(null);

  const sheetOf = (handle: HTMLElement): HTMLElement =>
    (handle.closest('[data-sheet]') as HTMLElement | null) || (handle.parentElement as HTMLElement) || handle;

  const place = (sheet: HTMLElement, down: number, animate: boolean) => {
    sheet.style.transition = animate ? 'transform 180ms ease-out' : 'none';
    sheet.style.transform = down > 0 ? `translateY(${down}px)` : '';
  };

  return (
    <div
      className={`${className} cursor-grab active:cursor-grabbing select-none`}
      style={{ touchAction: 'none' }}
      data-sheet-handle
      aria-hidden="true"
      onPointerDown={event => {
        const sheet = sheetOf(event.currentTarget);
        drag.current = { y: event.clientY, at: Date.now(), sheet, id: event.pointerId };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={event => {
        const now = drag.current;
        if (!now || now.id !== event.pointerId) return;
        place(now.sheet, Math.max(0, event.clientY - now.y), false);
      }}
      onPointerUp={event => {
        const now = drag.current;
        if (!now || now.id !== event.pointerId) return;
        drag.current = null;
        const down = Math.max(0, event.clientY - now.y);
        const speed = down / Math.max(1, Date.now() - now.at);
        const height = now.sheet.getBoundingClientRect().height || 400;
        if (down > Math.min(120, height * 0.25) || (down > 30 && speed > 0.6)) {
          place(now.sheet, height, true);
          window.setTimeout(onClose, 160);
        } else {
          place(now.sheet, 0, true);
        }
      }}
      onPointerCancel={() => {
        const now = drag.current;
        drag.current = null;
        if (now) place(now.sheet, 0, true);
      }}
    >
      <div className="w-10 h-1.5 rounded-full bg-border" />
    </div>
  );
}
