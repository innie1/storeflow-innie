import type { HandoverVisit } from '@/lib/laundry-handover-report';

export default function HandoverList({ visits }: { visits: HandoverVisit[] }) {
  return <ul className="space-y-2 p-3">{visits.map((visit,i) => <li key={i} className="rounded-lg bg-surface-2 p-2 text-sm">
    <b>Order {visit.order}</b> · {new Date(visit.at).toLocaleString()}
    {visit.items && <p>{visit.items}</p>}<p>Collected {visit.count ?? 'unknown'} · Left at shop {visit.remaining ?? 'unknown'}</p>
  </li>)}</ul>;
}
