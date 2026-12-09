import { useRef, useState } from 'react';
import { FileSpreadsheet, FileText, X } from 'lucide-react';
import ScrollLock from '@/components/ScrollLock';
import { downloadReportFile, historyReportFile, type HistoryReportFormat, type HistoryReportRow } from '@/lib/export-data';
import { showToast } from '@/components/Toast';

interface Props {
  storeName: string;
  period: string;
  rows: HistoryReportRow[];
  onClose: () => void;
}

export default function ShareHistorySheet({ storeName, period, rows, onClose }: Props) {
  const [format, setFormat] = useState<HistoryReportFormat>('pdf');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);

  const send = async (share: boolean) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      const file = historyReportFile(storeName, period, rows, format);
      const data = { files: [file] };
      if (share && navigator.share && (!navigator.canShare || navigator.canShare(data))) {
        await navigator.share(data);
      } else {
        downloadReportFile(file, file.name);
        if (share) showToast('A copy was saved. You can attach it in the app you want to share it with.');
      }
      onClose();
    } catch (error) {
      if ((error as { name?: string } | null)?.name !== 'AbortError') {
        showToast('Could not share the file. Try Save a copy.', 'error');
      }
    } finally {
      working.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/60 p-3 sm:items-center" onClick={() => { if (!busy) onClose(); }}>
      <ScrollLock />
      <section role="dialog" aria-modal="true" aria-label="Share report" className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-card p-4"
        onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape' && !busy) onClose(); }}>
        <div className="flex items-center justify-between">
          <h3 className="font-display text-xl font-black">Share report</h3>
          <button type="button" aria-label="Close share report" disabled={busy} onClick={onClose} className="grid h-10 w-10 place-items-center"><X className="h-5 w-5" /></button>
        </div>
        <fieldset disabled={busy} className="space-y-2">
          <legend className="sr-only">File format</legend>
          {([
            { value: 'pdf', label: 'PDF', Icon: FileText },
            { value: 'excel', label: 'Excel (.csv)', Icon: FileSpreadsheet },
          ] as const).map(({ value, label, Icon }) => (
            <label key={value} className={'flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border p-3 font-bold ' + (format === value ? 'border-primary' : 'border-border bg-surface-2')}>
              <Icon aria-hidden="true" className="h-5 w-5" />
              <span className="flex-1">{label}</span>
              <input type="radio" name="history-report-format" checked={format === value} onChange={() => setFormat(value)} className="h-4 w-4 accent-primary" />
            </label>
          ))}
        </fieldset>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" disabled={busy} onClick={() => void send(false)} className="min-h-11 rounded-xl border border-border bg-surface-2 font-bold">Save a copy</button>
          <button type="button" disabled={busy} onClick={() => void send(true)} className="min-h-11 rounded-xl bg-primary font-bold text-primary-foreground">Share file</button>
        </div>
      </section>
    </div>
  );
}
