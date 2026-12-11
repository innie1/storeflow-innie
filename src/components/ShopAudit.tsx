import { useEffect, useMemo, useState } from 'react';
import { ClipboardCheck, Check, X, ChevronLeft, ChevronRight, Banknote, Shirt, Package, UserRound, Receipt, KeyRound, Search, Plus } from 'lucide-react';
import type { ShopAudit as Audit, ShopAuditPerson, ShopAuditReason, ShopAuditSignature, StoreData } from '@/types/store';
import {
  AUDIT_REASONS, auditPeople, auditProblems, auditReportText, auditSteps, auditUnchecked, cashDifference, codeMatches,
  isLeaving, saveSignedAudit, signedAudits, signersNeeded, startShopAudit, stockDifference, type AuditStep,
} from '@/lib/shop-audit';
import { shopLaundryRecords } from '@/lib/shop-laundry';
import { runsATill } from '@/lib/business-runtime';
import { saveStoreDurably } from '@/lib/store-data';
import { showToast } from '@/components/Toast';
import WorkerLeavingSheet from '@/components/staff/WorkerLeavingSheet';

const naira = (value: number) => `₦${Math.round(value).toLocaleString()}`;
const draftKey = (code: string) => `storeflow:shop-audit-draft:${code}`;
const STEP_INFO: Record<AuditStep, { title: string; Icon: typeof Banknote }> = {
  cash: { title: 'Cash', Icon: Banknote },
  clothes: { title: 'Clothes in shop', Icon: Shirt },
  stock: { title: 'Stock', Icon: Package },
  owed: { title: 'Customers owe us', Icon: UserRound },
  we_owe: { title: 'We owe others', Icon: Receipt },
  things: { title: 'Machines and keys', Icon: KeyRound },
};

function readDraft(code: string): Audit | null {
  try { const raw = localStorage.getItem(draftKey(code)); return raw ? JSON.parse(raw) as Audit : null; } catch { return null; }
}
function writeDraft(code: string, audit: Audit | null) {
  try { if (audit) localStorage.setItem(draftKey(code), JSON.stringify(audit)); else localStorage.removeItem(draftKey(code)); } catch { /* full phone: the audit still works, it just is not kept between visits */ }
}

/** A number box that keeps "blank" apart from 0. */
function CountBox({ value, onChange, label }: { value?: number; onChange: (value: number | undefined) => void; label: string }) {
  return (
    <input
      type="number" inputMode="decimal" min={0} aria-label={label}
      value={value ?? ''}
      onChange={e => { const raw = e.target.value; onChange(raw === '' ? undefined : Math.max(0, Number(raw))); }}
      className="w-24 px-2 py-1.5 rounded-lg border border-border bg-background text-sm font-display font-bold text-right"
    />
  );
}

function NoteBox({ value, onChange, placeholder }: { value?: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <input value={value || ''} onChange={e => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder}
      className="w-full mt-1.5 px-2 py-1.5 rounded-lg border border-border bg-background text-xs" />
  );
}

function YesNo({ value, yes, no, onChange }: { value?: boolean; yes: string; no: string; onChange: (value: boolean) => void }) {
  return (
    <div className="flex gap-1 shrink-0">
      <button type="button" onClick={() => onChange(true)} aria-pressed={value === true}
        className={`px-2 py-1 rounded-lg border text-[11px] font-display font-bold ${value === true ? 'border-success bg-success/15 text-success' : 'border-border text-muted-foreground'}`}>{yes}</button>
      <button type="button" onClick={() => onChange(false)} aria-pressed={value === false}
        className={`px-2 py-1 rounded-lg border text-[11px] font-display font-bold ${value === false ? 'border-destructive bg-destructive/15 text-destructive' : 'border-border text-muted-foreground'}`}>{no}</button>
    </div>
  );
}

/** The signed audit, read-only: the result screen and the past audits both use it. */
function AuditResult({ store, audit }: { store: StoreData; audit: Audit }) {
  const problems = auditProblems(audit);
  const cash = cashDifference(audit);
  const unchecked = auditUnchecked(audit);
  const owed = audit.owedToUs.reduce((sum, debt) => sum + debt.balance, 0);
  const weOwe = audit.weOwe.reduce((sum, item) => sum + item.amount, 0);
  const missing = audit.clothes.filter(bag => bag.found === false).length;
  const stockOff = audit.stock.filter(line => stockDifference(line)).length;
  const gone = audit.equipment.filter(thing => thing.here === false).length;
  const row = (label: string, value: string, tone = '') => (
    <div className="flex justify-between gap-2 py-1.5 border-b border-border last:border-0 text-xs">
      <span className="text-muted-foreground">{label}</span><span className={`font-display font-bold text-right ${tone}`}>{value}</span>
    </div>
  );
  const when = new Date(audit.signedAt || audit.startedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return (
    <div className="p-3.5 rounded-2xl bg-card shadow-card space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-display font-bold text-base">Audit · {when}</h3>
        <span className={`text-[11px] font-display font-bold px-2 py-0.5 rounded-full ${problems.length ? 'bg-warning/15 text-warning' : 'bg-success/15 text-success'}`}>
          {problems.length ? `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}` : 'All matched'}
        </span>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {AUDIT_REASONS.find(r => r.id === audit.reason)?.label}
        {audit.leaving ? ` · ${audit.leaving.name} leaving` : ''}{audit.takingOver ? ` · ${audit.takingOver.name} taking over` : ''}
      </p>
      <div>
        {row('Cash', audit.cash.counted === undefined ? 'Not counted' : audit.cash.expected === null ? `${naira(audit.cash.counted)} (first count)` : cash ? `${naira(Math.abs(cash))} ${cash < 0 ? 'short' : 'over'}` : 'Matches', cash ? 'text-destructive' : cash === 0 ? 'text-success' : '')}
        {audit.clothes.length > 0 && row('Clothes', missing ? `${missing} ${missing === 1 ? 'bag' : 'bags'} missing` : unchecked.clothes ? `${unchecked.clothes} not checked` : 'All here', missing ? 'text-destructive' : unchecked.clothes ? '' : 'text-success')}
        {audit.stock.length > 0 && row('Stock', stockOff ? `${stockOff} not matching` : unchecked.stock === audit.stock.length ? 'Not counted' : unchecked.stock ? `Match · ${unchecked.stock} not counted` : 'All match', stockOff ? 'text-destructive' : unchecked.stock === audit.stock.length ? '' : 'text-success')}
        {audit.owedToUs.length > 0 && row('Customers owe', `${naira(owed)}${audit.owedToUs.some(d => d.queried) ? ` · ${audit.owedToUs.filter(d => d.queried).length} queried` : ''}`)}
        {audit.weOwe.length > 0 && row('We owe', naira(weOwe))}
        {row('Machines, keys', gone ? `${gone} not here` : 'All here', gone ? 'text-destructive' : 'text-success')}
      </div>
      {audit.signatures.length > 0 && (
        <div className="grid grid-cols-2 gap-1.5">
          {audit.signatures.map(s => (
            <div key={`${s.name}-${s.staffId || s.role}`} className="rounded-lg border border-border p-1.5 text-center text-[11px]">
              <span className={s.signed ? 'text-success' : 'text-warning'}>{s.signed ? '✓' : '!'}</span> {s.name}
              <p className="text-muted-foreground">{s.signed ? 'signed' : 'did not sign'}</p>
            </div>
          ))}
        </div>
      )}
      <button type="button" onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(auditReportText(store, audit))}`, '_blank', 'noopener')}
        className="text-xs font-display font-semibold text-primary">Send report on WhatsApp</button>
    </div>
  );
}

/**
 * Shop audit: what the app says should be in the shop beside what is really
 * counted, step by step, then signed. See lib/shop-audit.
 */
export default function ShopAudit({ store, onUpdate, currentUser }: { store: StoreData; onUpdate: (store: StoreData) => void; currentUser?: any }) {
  const role = String(currentUser?.role || '');
  const me: ShopAuditPerson = { name: currentUser?.name || (role === 'owner' ? 'Owner' : 'Staff'), role: role || 'owner', staffId: role === 'owner' ? undefined : currentUser?.id };
  const [audit, setAudit] = useState<Audit | null>(() => readDraft(store.accessCode));
  const [stepIndex, setStepIndex] = useState(0);
  const [signing, setSigning] = useState(false);
  const [done, setDone] = useState<Audit | null>(null);
  const [viewing, setViewing] = useState<Audit | null>(null);
  const [leavingSheet, setLeavingSheet] = useState(false);

  useEffect(() => { writeDraft(store.accessCode, audit); }, [store.accessCode, audit]);

  if (role !== 'owner' && role !== 'manager') {
    return <p className="text-xs text-muted-foreground p-4 rounded-2xl bg-card shadow-card">Only the owner or a manager can audit the shop.</p>;
  }
  if (store.staffDevice) {
    return <p className="text-xs text-muted-foreground p-4 rounded-2xl bg-card shadow-card">Do the audit on the shop's main phone, so it is kept with the shop's records.</p>;
  }

  const change = (update: (audit: Audit) => Audit) => setAudit(current => current ? update(current) : current);

  if (leavingSheet && done?.leaving?.staffId) {
    const member = (store.staffMembers || []).find(m => m.id === done.leaving?.staffId);
    if (member) return <WorkerLeavingSheet store={store} member={member} onUpdate={onUpdate} onClose={() => setLeavingSheet(false)} />;
  }

  if (done) {
    const stillOnTeam = done.leaving?.staffId && (store.staffMembers || []).some(m => m.id === done.leaving?.staffId);
    return (
      <div className="space-y-3 animate-fade-in">
        <AuditResult store={store} audit={done} />
        {role === 'owner' && stillOnTeam && (
          <button type="button" onClick={() => setLeavingSheet(true)} className="w-full py-2.5 rounded-xl border border-border text-sm font-display font-bold">
            Finish {done.leaving!.name}'s leaving (pay and access)
          </button>
        )}
        <button type="button" onClick={() => setDone(null)} className="w-full py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-display font-bold">Done</button>
      </div>
    );
  }

  if (!audit) {
    return viewing
      ? (
        <div className="space-y-3 animate-fade-in">
          <button type="button" onClick={() => setViewing(null)} className="flex items-center gap-1 text-xs font-display font-semibold text-primary"><ChevronLeft className="w-4 h-4" /> All audits</button>
          <AuditResult store={store} audit={viewing} />
        </div>
      )
      : <AuditStartCard store={store} me={me} onStart={started => { setAudit(started); setStepIndex(0); setSigning(false); }} onView={setViewing} />;
  }

  const steps = auditSteps(audit);
  const step = steps[Math.min(stepIndex, steps.length - 1)];

  if (signing) {
    return <SignCard store={store} audit={audit} onBack={() => setSigning(false)} onChange={setAudit}
      onSaved={signed => { setAudit(null); setSigning(false); setDone(signed); }} onUpdate={onUpdate} />;
  }

  const { title, Icon } = STEP_INFO[step];
  return (
    <div className="space-y-3 animate-fade-in">
      <div className="flex items-center justify-between">
        <p className="text-[11px] text-muted-foreground">Step {stepIndex + 1} of {steps.length}</p>
        <button type="button" onClick={() => { if (window.confirm('Stop this audit? What was counted so far is lost.')) setAudit(null); }} className="text-[11px] font-display font-semibold text-muted-foreground">Stop audit</button>
      </div>
      <div className="flex gap-1">{steps.map((s, i) => <div key={s} className={`h-1 flex-1 rounded-full ${i <= stepIndex ? 'bg-primary' : 'bg-surface-2'}`} />)}</div>

      <div className="p-3.5 rounded-2xl bg-card shadow-card space-y-3">
        <h3 className="font-display font-bold text-base flex items-center gap-1.5"><Icon className="w-4 h-4" /> {title}</h3>
        {step === 'cash' && <CashStep store={store} audit={audit} change={change} />}
        {step === 'clothes' && <ClothesStep audit={audit} change={change} />}
        {step === 'stock' && <StockStep audit={audit} change={change} />}
        {step === 'owed' && <OwedStep audit={audit} change={change} />}
        {step === 'we_owe' && <WeOweStep audit={audit} />}
        {step === 'things' && <ThingsStep audit={audit} change={change} />}
      </div>

      <div className="flex gap-2">
        {stepIndex > 0 && (
          <button type="button" onClick={() => setStepIndex(i => i - 1)} className="flex-1 py-2.5 rounded-xl border border-border text-sm font-display font-bold flex items-center justify-center gap-1"><ChevronLeft className="w-4 h-4" /> Back</button>
        )}
        <button type="button"
          onClick={() => stepIndex + 1 < steps.length ? setStepIndex(i => i + 1) : setSigning(true)}
          className="flex-1 py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-display font-bold flex items-center justify-center gap-1">
          {stepIndex + 1 < steps.length ? <>Next <ChevronRight className="w-4 h-4" /></> : 'Check and sign'}
        </button>
      </div>
    </div>
  );
}

type Change = (update: (audit: Audit) => Audit) => void;

function AuditStartCard({ store, me, onStart, onView }: { store: StoreData; me: ShopAuditPerson; onStart: (audit: Audit) => void; onView: (audit: Audit) => void }) {
  const isOwner = me.role === 'owner';
  const [reason, setReason] = useState<ShopAuditReason>('spot_check');
  const [leavingId, setLeavingId] = useState('');
  const [takingId, setTakingId] = useState('');
  const people = useMemo(() => auditPeople(store), [store]);
  const keyOf = (person: ShopAuditPerson) => person.staffId || 'owner';
  const team = people.filter(person => person.staffId);
  // Nobody audits their own leaving, and only the owner audits a manager's.
  const canLeave = team.filter(person => (reason === 'manager_leaving' ? person.role === 'manager' : person.role !== 'manager') && person.staffId !== me.staffId);
  const leaving = canLeave.find(person => keyOf(person) === leavingId);
  const takers = people.filter(person => keyOf(person) !== leavingId);
  const takingOver = takers.find(person => keyOf(person) === takingId);
  const reasons = AUDIT_REASONS.filter(r => r.id !== 'manager_leaving' || isOwner);
  const ready = !isLeaving(reason) || (leaving && takingOver);
  const past = signedAudits(store);

  return (
    <div className="space-y-4 animate-fade-in">
      <div className="p-3.5 rounded-2xl bg-card shadow-card space-y-3">
        <h3 className="font-display font-bold text-base flex items-center gap-1.5"><ClipboardCheck className="w-4 h-4" /> Shop audit</h3>
        <div>
          <p className="text-[11px] text-muted-foreground mb-1">Why?</p>
          <div className="flex flex-wrap gap-1.5">
            {reasons.map(r => (
              <button key={r.id} type="button" aria-pressed={reason === r.id} onClick={() => { setReason(r.id); setLeavingId(''); }}
                className={`px-3 py-1.5 rounded-full border text-xs font-display font-bold ${reason === r.id ? 'border-primary text-primary bg-primary/10' : 'border-border/60 text-muted-foreground'}`}>{r.label}</button>
            ))}
          </div>
        </div>
        {isLeaving(reason) && (
          <div className="grid grid-cols-2 gap-2">
            <label className="text-[11px] text-muted-foreground">Leaving
              <select value={leavingId} onChange={e => setLeavingId(e.target.value)} className="mt-1 w-full px-2 py-1.5 rounded-lg border border-border bg-background text-sm text-foreground">
                <option value="">Pick…</option>
                {canLeave.map(person => <option key={keyOf(person)} value={keyOf(person)}>{person.name}</option>)}
              </select>
            </label>
            <label className="text-[11px] text-muted-foreground">Taking over
              <select value={takingId} onChange={e => setTakingId(e.target.value)} className="mt-1 w-full px-2 py-1.5 rounded-lg border border-border bg-background text-sm text-foreground">
                <option value="">Pick…</option>
                {takers.map(person => <option key={keyOf(person)} value={keyOf(person)}>{person.name}</option>)}
              </select>
            </label>
            {canLeave.length === 0 && <p className="col-span-2 text-[11px] text-warning">Nobody on the team can be picked for this.</p>}
          </div>
        )}
        <p className="text-[11px] text-muted-foreground">
          The app fills in what should be in the shop. Count what is really there. {isLeaving(reason) ? 'Both people sign at the end.' : 'You sign at the end.'}
        </p>
        <button type="button" disabled={!ready}
          onClick={() => onStart(startShopAudit(store, { reason, by: me, leaving: isLeaving(reason) ? leaving : undefined, takingOver: isLeaving(reason) ? takingOver : undefined }, shopLaundryRecords(store.accessCode)))}
          className="w-full py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-display font-bold disabled:opacity-50">
          {ready ? 'Start audit' : 'Pick both people first'}
        </button>
      </div>

      {past.length > 0 && (
        <div className="p-3.5 rounded-2xl bg-card shadow-card">
          <h3 className="font-display font-bold text-sm mb-1">Past audits</h3>
          <ul className="divide-y divide-border">
            {past.slice(0, 12).map(audit => {
              const problems = auditProblems(audit).length;
              return (
                <li key={audit.id}>
                  <button type="button" onClick={() => onView(audit)} className="w-full py-2 flex items-center justify-between gap-2 text-left text-xs">
                    <span className="min-w-0 truncate">
                      {new Date(audit.signedAt || audit.startedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                      {' · '}{audit.leaving ? `${audit.leaving.name} leaving` : AUDIT_REASONS.find(r => r.id === audit.reason)?.label}
                    </span>
                    <span className={`shrink-0 font-display font-bold ${problems ? 'text-warning' : 'text-success'}`}>{problems ? `${problems} problems` : 'All matched'}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function CashStep({ store, audit, change }: { store: StoreData; audit: Audit; change: Change }) {
  const difference = cashDifference(audit);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3 items-end">
        <div>
          <p className="text-[11px] text-muted-foreground">App says</p>
          <p className="font-display font-black text-lg">{audit.cash.expected === null ? '—' : naira(audit.cash.expected)}</p>
        </div>
        <div>
          <p className="text-[11px] text-muted-foreground">Counted</p>
          <CountBox label="Cash counted" value={audit.cash.counted} onChange={counted => change(a => ({ ...a, cash: { ...a.cash, counted } }))} />
        </div>
      </div>
      {audit.cash.expected === null && (
        <p className="text-[11px] text-muted-foreground">
          {runsATill(store) ? 'The app has no cash figure yet.' : 'This is the first audit, so this count becomes the starting cash.'} The next audit checks against it.
        </p>
      )}
      {difference !== null && (
        <p className={`text-sm font-display font-bold ${difference === 0 ? 'text-success' : 'text-destructive'}`}>
          {difference === 0 ? 'Matches' : `${naira(Math.abs(difference))} ${difference < 0 ? 'short' : 'over'}`}
        </p>
      )}
      {!!difference && <NoteBox value={audit.cash.note} placeholder="Why? e.g. gave change, no receipt" onChange={note => change(a => ({ ...a, cash: { ...a.cash, note } }))} />}
    </div>
  );
}

function ClothesStep({ audit, change }: { audit: Audit; change: Change }) {
  const set = (ref: string, patch: Partial<Audit['clothes'][number]>) => change(a => ({ ...a, clothes: a.clothes.map(bag => bag.ref === ref ? { ...bag, ...patch } : bag) }));
  const here = audit.clothes.filter(bag => bag.found).length;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-muted-foreground">{here} of {audit.clothes.length} bags found</span>
        <button type="button" onClick={() => change(a => ({ ...a, clothes: a.clothes.map(bag => bag.found === undefined ? { ...bag, found: true } : bag) }))}
          className="font-display font-semibold text-primary">Mark the rest here</button>
      </div>
      <ul className="divide-y divide-border">
        {audit.clothes.map(bag => (
          <li key={bag.ref} className="py-2">
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0 text-xs">
                <p className="font-display font-bold truncate">{bag.tag || 'No tag'} · {bag.customer}</p>
                <p className="text-[11px] text-muted-foreground">{bag.pieces} pcs{bag.shelf ? ` · ${bag.shelf}` : ''}</p>
              </div>
              <YesNo value={bag.found} yes="Here" no="Missing" onChange={found => set(bag.ref, { found })} />
            </div>
            {bag.found === false && <NoteBox value={bag.note} placeholder="What happened?" onChange={note => set(bag.ref, { note })} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function StockStep({ audit, change }: { audit: Audit; change: Change }) {
  const [query, setQuery] = useState('');
  const set = (id: string, patch: Partial<Audit['stock'][number]>) => change(a => ({ ...a, stock: a.stock.map(line => line.id === id ? { ...line, ...patch } : line) }));
  const shown = audit.stock.filter(line => line.name.toLowerCase().includes(query.trim().toLowerCase()));
  const counted = audit.stock.filter(line => line.counted !== undefined).length;
  return (
    <div className="space-y-2">
      <p className="text-[11px] text-muted-foreground">{counted} of {audit.stock.length} counted. Tap ✓ when the count is the same as the app. Anything left blank is kept as not counted.</p>
      {audit.stock.length > 8 && (
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2 top-2.5 text-muted-foreground" />
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Find an item" aria-label="Find an item"
            className="w-full pl-7 pr-2 py-1.5 rounded-lg border border-border bg-background text-xs" />
        </div>
      )}
      <ul className="divide-y divide-border">
        {shown.map(line => {
          const difference = stockDifference(line);
          return (
            <li key={`${line.kind}-${line.id}`} className="py-2">
              <div className="flex items-center gap-2">
                <div className="flex-1 min-w-0 text-xs">
                  <p className="font-display font-bold truncate">{line.name}</p>
                  <p className="text-[11px] text-muted-foreground">
                    App says {line.expected === null ? '—' : `${line.expected}${line.unit ? ` ${line.unit}` : ''}`}
                    {difference ? <span className="text-destructive font-bold"> · {difference > 0 ? '+' : ''}{difference}</span> : null}
                  </p>
                </div>
                {line.expected !== null && (
                  <button type="button" aria-label={`${line.name} matches`} onClick={() => set(line.id, { counted: line.expected! })}
                    className={`p-1.5 rounded-lg border ${line.counted !== undefined && !difference ? 'border-success text-success bg-success/15' : 'border-border text-muted-foreground'}`}><Check className="w-3.5 h-3.5" /></button>
                )}
                <CountBox label={`${line.name} counted`} value={line.counted} onChange={value => set(line.id, { counted: value })} />
              </div>
              {!!difference && <NoteBox value={line.note} placeholder="Why?" onChange={note => set(line.id, { note })} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function OwedStep({ audit, change }: { audit: Audit; change: Change }) {
  const set = (id: string, patch: Partial<Audit['owedToUs'][number]>) => change(a => ({ ...a, owedToUs: a.owedToUs.map(debt => debt.id === id ? { ...debt, ...patch } : debt) }));
  const total = audit.owedToUs.reduce((sum, debt) => sum + debt.balance, 0);
  return (
    <div className="space-y-1">
      <p className="text-[11px] text-muted-foreground">{naira(total)} from {audit.owedToUs.length} {audit.owedToUs.length === 1 ? 'customer' : 'customers'}. Tap Query on any that is not right.</p>
      <ul className="divide-y divide-border">
        {audit.owedToUs.map(debt => (
          <li key={debt.id} className="py-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="flex-1 min-w-0 truncate font-display font-bold">{debt.customer}</span>
              <span className="font-display font-bold">{naira(debt.balance)}</span>
              <button type="button" aria-pressed={!!debt.queried} onClick={() => set(debt.id, { queried: !debt.queried })}
                className={`px-2 py-1 rounded-lg border text-[11px] font-display font-bold ${debt.queried ? 'border-warning bg-warning/15 text-warning' : 'border-border text-muted-foreground'}`}>Query</button>
            </div>
            {debt.queried && <NoteBox value={debt.note} placeholder="What is not right?" onChange={note => set(debt.id, { note })} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function WeOweStep({ audit }: { audit: Audit }) {
  const total = audit.weOwe.reduce((sum, item) => sum + item.amount, 0);
  return (
    <div className="space-y-1">
      <p className="text-[11px] text-muted-foreground">So the person taking over knows what is due. {naira(total)} in all.</p>
      <ul className="divide-y divide-border">
        {audit.weOwe.map(item => (
          <li key={item.id} className="py-2 flex justify-between gap-2 text-xs"><span className="min-w-0 truncate">{item.label}</span><span className="font-display font-bold">{naira(item.amount)}</span></li>
        ))}
      </ul>
    </div>
  );
}

function ThingsStep({ audit, change }: { audit: Audit; change: Change }) {
  const [name, setName] = useState('');
  const set = (id: string, patch: Partial<Audit['equipment'][number]>) => change(a => ({ ...a, equipment: a.equipment.map(thing => thing.id === id ? { ...thing, ...patch } : thing) }));
  const add = () => {
    const clean = name.trim();
    if (!clean) return;
    change(a => ({ ...a, equipment: [...a.equipment, { id: `thing-${Date.now().toString(36)}`, name: clean }] }));
    setName('');
  };
  return (
    <div className="space-y-1">
      <ul className="divide-y divide-border">
        {audit.equipment.map(thing => (
          <li key={thing.id} className="py-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="flex-1 min-w-0 truncate font-display font-bold">{thing.name}</span>
              <YesNo value={thing.here} yes="Here" no="Not here" onChange={here => set(thing.id, { here })} />
            </div>
            {thing.here === false && <NoteBox value={thing.note} placeholder="Where is it?" onChange={note => set(thing.id, { note })} />}
          </li>
        ))}
      </ul>
      <div className="flex gap-1.5 pt-1">
        <input value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); }} placeholder="Add something, e.g. scale" aria-label="Add something to check"
          className="flex-1 px-2 py-1.5 rounded-lg border border-border bg-background text-xs" />
        <button type="button" onClick={add} aria-label="Add" className="px-2 rounded-lg border border-border"><Plus className="w-4 h-4" /></button>
      </div>
    </div>
  );
}

function SignCard({ store, audit, onBack, onChange, onSaved, onUpdate }: {
  store: StoreData; audit: Audit; onBack: () => void; onChange: (audit: Audit) => void; onSaved: (audit: Audit) => void; onUpdate: (store: StoreData) => void;
}) {
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [absentNote, setAbsentNote] = useState('');
  const [applyCounts, setApplyCounts] = useState(true);
  const [saving, setSaving] = useState(false);
  const needed = signersNeeded(audit);
  const keyOf = (person: ShopAuditPerson) => person.staffId || 'owner';
  const signatureOf = (person: ShopAuditPerson) => audit.signatures.find(s => keyOf(s) === keyOf(person));
  const problems = auditProblems(audit);
  const unchecked = auditUnchecked(audit);
  const anyCount = audit.cash.counted !== undefined || audit.stock.some(line => line.counted !== undefined);
  const allSigned = needed.every(person => signatureOf(person));

  const addSignature = (signature: ShopAuditSignature) => onChange({ ...audit, signatures: [...audit.signatures.filter(s => keyOf(s) !== keyOf(signature)), signature] });
  const sign = async (person: ShopAuditPerson) => {
    if (!await codeMatches(store, person, codes[keyOf(person)] || '')) {
      setErrors(e => ({ ...e, [keyOf(person)]: 'That code is not right.' }));
      return;
    }
    setErrors(e => ({ ...e, [keyOf(person)]: '' }));
    addSignature({ ...person, signed: true, at: new Date().toISOString() });
  };

  const save = async () => {
    setSaving(true);
    try {
      const next = saveSignedAudit(store, audit, { applyCounts: applyCounts && anyCount });
      await saveStoreDurably(next);
      onUpdate(next);
      showToast('Audit signed and saved.');
      onSaved(next.shopAudits![0]);
    } catch {
      showToast('The audit could not be saved. Try again.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const notChecked = [
    unchecked.cash && 'cash',
    unchecked.clothes && `${unchecked.clothes} bags`,
    unchecked.stock && `${unchecked.stock} stock items`,
    unchecked.things && `${unchecked.things} machines or keys`,
  ].filter(Boolean);

  return (
    <div className="space-y-3 animate-fade-in">
      <button type="button" onClick={onBack} className="flex items-center gap-1 text-xs font-display font-semibold text-primary"><ChevronLeft className="w-4 h-4" /> Back to counting</button>
      <div className="p-3.5 rounded-2xl bg-card shadow-card space-y-3">
        <h3 className="font-display font-bold text-base">Check and sign</h3>
        {problems.length
          ? <ul className="space-y-1">{problems.map(p => <li key={p} className="text-xs text-destructive font-display font-bold flex items-center gap-1"><X className="w-3.5 h-3.5" /> {p}</li>)}</ul>
          : <p className="text-xs text-success font-display font-bold flex items-center gap-1"><Check className="w-3.5 h-3.5" /> Everything counted matches</p>}
        {notChecked.length > 0 && <p className="text-[11px] text-warning">Not checked: {notChecked.join(', ')}. They are kept as not checked.</p>}
        {anyCount && (
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" checked={applyCounts} onChange={e => setApplyCounts(e.target.checked)} className="mt-0.5" />
            <span>Make these counts the shop's new {runsATill(store) ? 'cash and ' : ''}stock figures</span>
          </label>
        )}

        <div className="space-y-2 pt-1 border-t border-border">
          {needed.map(person => {
            const signature = signatureOf(person);
            const leaver = isLeaving(audit.reason) && keyOf(person) === keyOf(audit.leaving || person) && !!audit.leaving;
            return (
              <div key={keyOf(person)} className="pt-2">
                <p className="text-xs font-display font-bold">{person.name} <span className="text-muted-foreground font-normal">· {leaver ? 'leaving' : isLeaving(audit.reason) ? 'taking over' : 'did the count'}</span></p>
                {signature
                  ? <p className={`text-[11px] font-display font-bold ${signature.signed ? 'text-success' : 'text-warning'}`}>{signature.signed ? '✓ Signed' : `Not signed: ${signature.note || 'not here'}`}</p>
                  : (
                    <>
                      <div className="flex gap-1.5 mt-1">
                        <input type="password" inputMode="numeric" autoComplete="off" aria-label={`${person.name}'s code`}
                          placeholder={person.role === 'owner' && !person.staffId ? 'Store access code' : 'Their PIN'}
                          value={codes[keyOf(person)] || ''} onChange={e => setCodes(c => ({ ...c, [keyOf(person)]: e.target.value }))}
                          className="flex-1 px-2 py-1.5 rounded-lg border border-border bg-background text-sm" />
                        <button type="button" onClick={() => sign(person)} className="px-3 rounded-lg bg-primary text-primary-foreground text-xs font-display font-bold">Sign</button>
                      </div>
                      {errors[keyOf(person)] && <p className="text-[11px] text-destructive mt-0.5">{errors[keyOf(person)]}</p>}
                      {leaver && (
                        <div className="flex gap-1.5 mt-1.5">
                          <input value={absentNote} onChange={e => setAbsentNote(e.target.value)} placeholder="Not here to sign? Say why" aria-label="Why they are not signing"
                            className="flex-1 px-2 py-1.5 rounded-lg border border-border bg-background text-xs" />
                          <button type="button" disabled={!absentNote.trim()} onClick={() => addSignature({ ...person, signed: false, at: new Date().toISOString(), note: absentNote.trim() })}
                            className="px-2 rounded-lg border border-border text-[11px] font-display font-bold disabled:opacity-50">Record</button>
                        </div>
                      )}
                    </>
                  )}
              </div>
            );
          })}
        </div>

        <button type="button" disabled={!allSigned || saving} onClick={save}
          className="w-full py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-display font-bold disabled:opacity-50">
          {allSigned ? (saving ? 'Saving…' : 'Save audit') : 'Waiting for signatures'}
        </button>
        <p className="text-[11px] text-muted-foreground">Once saved, the audit can't be changed.</p>
      </div>
    </div>
  );
}
