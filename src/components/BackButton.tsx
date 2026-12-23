import type { CSSProperties } from 'react';
import { ChevronLeft } from 'lucide-react';
import { useHeaderHeight } from '@/hooks/use-header-height';

/**
 * The app's one Back button: an arrow and the word, the same on every page.
 *
 * `label` is for screen readers, and says where it goes when that helps. The
 * button is small, so the part that can be tapped reaches a little past it.
 */
export default function BackButton({ onClick, label = 'Back' }: { onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      data-back-button
      className="relative shrink-0 flex w-fit items-center gap-1 h-8 pl-1.5 pr-3 rounded-full text-sm font-display font-semibold text-foreground bg-card/95 border border-border shadow-sm hover:bg-surface-2 active:scale-95 transition after:absolute after:-inset-1.5 after:content-['']"
    >
      <ChevronLeft className="w-5 h-5" aria-hidden /> Back
    </button>
  );
}

/**
 * Back at the top of a page, staying there while the page scrolls. Only the
 * button: no bar across the screen behind it.
 */
export function PinnedBack({ onClick, label, className = '' }: { onClick: () => void; label?: string; className?: string }) {
  const top = useHeaderHeight();
  const pinned: CSSProperties = { top };
  return (
    <div className={`sticky z-20 w-fit py-1 -mb-2 -ml-1 ${className}`} style={pinned} data-back-bar>
      <BackButton onClick={onClick} label={label} />
    </div>
  );
}
