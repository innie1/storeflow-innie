import type { ReactNode } from 'react';
import ScrollLock from '@/components/ScrollLock';

interface Props {
  title: string;
  message: string;
  children?: ReactNode;
  disabled?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function ConfirmUndoDialog({ title, message, children, disabled, busy, onCancel, onConfirm }: Props) {
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/60 p-3 sm:items-center" onClick={() => { if (!busy) onCancel(); }}>
      <ScrollLock />
      <form role="dialog" aria-label={title} aria-modal="true"
        className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-card p-4"
        onClick={event => event.stopPropagation()}
        onKeyDown={event => { if (event.key === 'Escape' && !busy) onCancel(); }}
        onSubmit={event => { event.preventDefault(); if (!disabled && !busy) onConfirm(); }}>
        <div>
          <h3 className="font-display text-lg font-black">{title}</h3>
          <p className="mt-2 text-sm text-muted-foreground">{message}</p>
        </div>
        {children}
        <div className="grid grid-cols-2 gap-2">
          <button autoFocus type="button" disabled={busy} onClick={onCancel} className="min-h-11 rounded-xl border border-border bg-surface-2 font-bold">Cancel</button>
          <button type="submit" disabled={disabled || busy} className="min-h-11 rounded-xl bg-destructive px-2 font-bold text-destructive-foreground disabled:opacity-40">
            {busy ? 'Saving…' : 'Confirm undo'}
          </button>
        </div>
      </form>
    </div>
  );
}
