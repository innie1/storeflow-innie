import jsPDF from 'jspdf';
import { StoreData } from '@/types/store';
import { getDashboardStats, getTotalInvestment } from '@/lib/store-data';

export function downloadReportFile(file: Blob, filename: string) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadBlob(content: string, filename: string, mime: string) {
  downloadReportFile(new Blob([content], { type: mime }), filename);
}

function csvEscape(v: string | number | undefined | null): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCSV(rows: (string | number | undefined | null)[][]): string {
  return rows.map(r => r.map(csvEscape).join(',')).join('\n');
}

const dateStamp = () => new Date().toISOString().slice(0, 10);

// ---------- HISTORY EXPORT ----------

export type HistoryReportFormat = 'pdf' | 'excel';

export interface HistoryReportRow {
  date: string;
  type: string;
  title: string;
  detail?: string;
  amount: number;
  code?: string;
}

export function historyReportFile(storeName: string, period: string, rows: HistoryReportRow[], format: HistoryReportFormat): File {
  const filename = storeName + '-transactions-' + dateStamp();
  if (format === 'excel') {
    const literal = (value: string) => /^[\s]*[=+@-]|^[\t\r]/.test(value) ? "'" + value : value;
    const cells = rows.map(row => [new Date(row.date).toLocaleString(), row.type, literal(row.title), literal(row.detail || ''), row.amount, literal(row.code || '')]);
    const csv = toCSV([['Date', 'Type', 'Transaction', 'Details', 'Amount (NGN)', 'Reference'], ...cells]);
    return new File(['\uFEFF', csv], filename + '.csv', { type: 'text/csv;charset=utf-8' });
  }

  const doc = new jsPDF();
  const margin = 14;
  let y = 17;
  doc.setFontSize(15);
  doc.text(storeName + ' - Payments & transactions', margin, y);
  doc.setFontSize(10);
  doc.text(period, margin, y += 7);
  y += 6;
  for (const row of rows) {
    if (y > 270) { doc.addPage(); y = 17; }
    const label = [new Date(row.date).toLocaleDateString(), row.type, row.title, row.detail, row.code].filter(Boolean).join(' | ');
    const lines: string[] = doc.splitTextToSize(label, 125).slice(0, 3);
    doc.text(lines, margin, y);
    doc.text('NGN ' + row.amount.toLocaleString(), 195, y, { align: 'right' });
    y += Math.max(lines.length * 5 + 2, 8);
  }
  return new File([doc.output('blob')], filename + '.pdf', { type: 'application/pdf' });
}

// ---------- ROI EXPORT ----------

export function exportROICSV(store: StoreData) {
  const stats = getDashboardStats(store);
  const totalInvested = getTotalInvestment(store);
  const roi = totalInvested > 0 ? (stats.netProfit / totalInvested) * 100 : 0;

  const rows: (string | number)[][] = [
    ['Metric', 'Value'],
    ['Store', store.storeName],
    ['Generated', new Date().toLocaleString()],
    ['Total Invested', totalInvested],
    ['Total Revenue', stats.totalRevenue],
    ['Profit on sales (before costs)', stats.totalProfit],
    ['Total Expenses', stats.totalExpenses],
    ['Net Profit (after costs)', stats.netProfit],
    ['ROI %', roi.toFixed(2)],
    [],
    ['Investment Date', 'Type', 'Amount', 'Note'],
    ...(store.investments || []).map(i => [
      new Date(i.date).toLocaleDateString(),
      i.type,
      i.amount,
      i.note,
    ]),
  ];

  downloadBlob(toCSV(rows), `${store.storeName}-roi-${dateStamp()}.csv`, 'text/csv');
}

export function exportROIPDF(store: StoreData) {
  const doc = new jsPDF();
  const stats = getDashboardStats(store);
  const totalInvested = getTotalInvestment(store);
  const roi = totalInvested > 0 ? (stats.netProfit / totalInvested) * 100 : 0;
  const margin = 14;
  let y = 18;

  doc.setFontSize(16);
  doc.text(`${store.storeName} — ROI Summary`, margin, y);
  y += 6;
  doc.setFontSize(9);
  doc.setTextColor(120);
  doc.text(`Generated ${new Date().toLocaleString()}`, margin, y);
  y += 10;

  doc.setTextColor(0);
  doc.setFontSize(20);
  doc.text(`ROI: ${roi.toFixed(1)}%`, margin, y);
  y += 10;

  doc.setFontSize(11);
  const lines = [
    `Total Invested:   NGN ${totalInvested.toLocaleString()}`,
    `Total Revenue:    NGN ${stats.totalRevenue.toLocaleString()}`,
    `Profit on sales (before costs): NGN ${stats.totalProfit.toLocaleString()}`,
    `Total Expenses:   NGN ${stats.totalExpenses.toLocaleString()}`,
    `Net Profit (after costs): NGN ${stats.netProfit.toLocaleString()}`,
    `Inventory Value:  NGN ${stats.inventoryValue.toLocaleString()}`,
  ];
  lines.forEach(l => { doc.text(l, margin, y); y += 6; });
  y += 4;

  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.text('Investment Log', margin, y);
  y += 6;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  (store.investments || []).forEach(inv => {
    if (y > 280) { doc.addPage(); y = 18; }
    doc.text(
      `${new Date(inv.date).toLocaleDateString()}  ${inv.type.toUpperCase().padEnd(11)}  NGN ${inv.amount.toLocaleString().padStart(10)}  ${inv.note}`,
      margin, y
    );
    y += 5;
  });

  doc.save(`${store.storeName}-roi-${dateStamp()}.pdf`);
}
