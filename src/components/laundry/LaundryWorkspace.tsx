import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { byContributor, recordedByLabel } from '@/lib/recorded-by';
import RecordedByFilter from '@/components/RecordedByFilter';
import type { Sale, StoreData, UndoReason } from '@/types/store';
import LaundryWalkInIntake from '@/components/laundry/LaundryWalkInIntake';
import {
  consumeLaundryWorkspaceView,
  consumeLaundryWorkspaceFilter,
  consumeLaundryWorkspaceSearch,
  getLaundryRecordSearchText,
  LAUNDRY_INTAKE_OPEN_SIGNAL,
  parseLaundryRecordMetadata,
  requestLaundryWorkspace,
  type LaundryWorkspaceView,
} from '@/lib/laundry-workspace';
import { describeDue, type DueLabel } from '@/lib/laundry-due';
import { checkSplit, laundryBalance, lastLaundryPayment, recordLaundryPayment, recordSplitLaundryPayment, reverseLaundryPayment } from '@/lib/laundry-money';
import {
  getLocalLaundryRecords,
  LAUNDRY_LOCAL_CHANGED_EVENT,
  LAUNDRY_SYNC_CHANGED_EVENT,
  LAUNDRY_SETTLED_STAGES,
  LAUNDRY_WORKFLOW_STAGES,
  mergeLaundryRecords,
  nextLaundryStage,
  updateLaundryOrderStage,
  savePartialLaundryPickup,
  type LaundryWorkflowStage,
  setLocalLaundryCollectedBy,
  setLocalLaundryCollectors,
} from '@/lib/laundry-offline';
import { stageButtonLabel } from '@/lib/laundry-offline';
import { washesClothes } from '@/lib/cost-estimator';
import { buildLaundryWhatsAppPayload, openLaundryWhatsApp } from '@/lib/laundry-whatsapp';
import { showToast } from '@/components/Toast';
import { saveStoreDurably } from '@/lib/store-data';
import { AlertTriangle, Undo2, Banknote, Landmark, Check, ChevronDown, ChevronUp, ClipboardList, Clock, Cloud, CloudOff, Copy, Ellipsis, MapPin, Pencil, Plus, Search, Shirt, Ticket, UserRound, X } from 'lucide-react';
import WhatsAppIcon from '@/components/icons/WhatsAppIcon';
import SheetHandle from '@/components/SheetHandle';
import BundlePhotos from '@/components/laundry/BundlePhotos';
import ClaimTicket from '@/components/laundry/ClaimTicket';
import ChangeServiceSheet from '@/components/laundry/ChangeServiceSheet';
import TakeBackSheet from '@/components/laundry/TakeBackSheet';
import ChangeCustomerSheet from '@/components/laundry/ChangeCustomerSheet';
import { GUIDE_STEP_SIGNAL, guideStepOnScreen } from '@/lib/guide-activity';
import LaundryRuns from '@/components/laundry/LaundryRuns';
import type { LaundryFulfillment, LaundryRunStatus } from '@/lib/laundry-runs';
import { bundleModifiers } from '@/lib/laundry-modifiers';
import { Bike } from 'lucide-react';
import LaundryEquipmentPanel from '@/components/laundry/LaundryEquipmentPanel';
import { bundleTimeline, decorateRecord, type DecoratedRecord } from '@/lib/laundry-records';
import { orderToLaundryRecord, shopLaundryRecords } from '@/lib/shop-laundry';
import { methodLabel, type CounterMethod } from '@/lib/payment-method';
import { isPerPieceWorker, workRecordFromOrder } from '@/lib/piece-work';
import { ironingRemaining, type IroningBundle } from '@/lib/ready-ironing';
import ConfirmIroning from '@/components/laundry/ConfirmIroning';
import { readLaundryPacking, stockUnits } from '@/lib/supply-stock';
import PartialPickupSheet, { type PickupPayment } from '@/components/laundry/PartialPickupSheet';
import type { PickupLine } from '@/lib/laundry-pickup';
import UndoPaymentSheet from '@/components/UndoPaymentSheet';
import { queueWorkerUndos, sendWorkerRecords } from '@/lib/staff-session';
import { LaundryIssuesList, ReportLaundryIssue, type IssueOrder } from '@/components/laundry/LaundryIssues';
import { LAUNDRY_ISSUES_CHANGED, readLaundryIssueCache, syncLaundryIssues } from '@/lib/laundry-issues';
import { useNoticeFocus } from '@/lib/notice-focus';

interface Props {
  store: StoreData;
  orders: any[];
  onOpenPriceList?: () => void;
  onUpdate: (store: StoreData) => void;
  /** Stamped onto every record taken in, so the shop can tell who did what. */
  currentUser?: { id?: string; name?: string; role?: string } | null;
}

type RecordFilter = 'all' | 'active' | 'ready' | 'overdue' | 'collected';

/** "8 Dec, 9:58": short enough to sit on one line of the card. */
const shortWhen = (at: number) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

const FILTERS: { id: RecordFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'ready', label: 'Ready' },
  { id: 'active', label: 'Active' },
  { id: 'collected', label: 'Collected' },
];

/** Everything a record row needs, derived once instead of on every render. */
/** Overdue first, then whatever the counter is most likely to be asked about. */
const SORT_KEY = 'storeflow_laundry_sort';

function urgencyRank(record: DecoratedRecord): number {
  if (record.overdue) return 0;
  if (record.stage === 'ready') return 1;
  if (record.stage === 'collected') return 3;
  return 2;
}

export default function LaundryWorkspace({ store, orders, onUpdate, currentUser, onOpenPriceList }: Props) {
  const [view, setView] = useState<LaundryWorkspaceView>(() => {
    const requested = consumeLaundryWorkspaceView();
    /*
     * A shop with nothing recorded opens on the intake, not on an empty list.
     *
     * The default was the record list, so a brand-new laundry arriving from
     * the Intake tab was shown "No laundry recorded yet" and a row of zeroes.
     * The setup walk's last step points at the button that starts a bundle,
     * and that button only exists on the intake view - so the step had no
     * target at all: the card appeared with nothing lit and nothing to press.
     * That is the "nothing happens, there is no place to click" this was
     * reported as, and it is also just the wrong screen to land on.
     */
    if (requested === 'records' && shopLaundryRecords(store.accessCode).length === 0) return 'record';
    return requested;
  });
  const [search, setSearch] = useState(consumeLaundryWorkspaceSearch);
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  /*
   * Opened on whatever sent us here.
   *
   * Somebody who tapped "3 late" on the home screen has already said what they
   * want to look at; landing them on the full book and letting them find it
   * again is the app forgetting what it was just told.
   */
  const [filter, setFilter] = useState<RecordFilter>(() => {
    const requested = consumeLaundryWorkspaceFilter();
    return FILTERS.some(item => item.id === requested) ? (requested as RecordFilter) : 'all';
  });
  const [showEquipment, setShowEquipment] = useState(false);
  const [reportIssue, setReportIssue] = useState<IssueOrder | null>(null);
  const [issueScope, setIssueScope] = useState<string | null>(null);
  const [issueVersion, setIssueVersion] = useState(0);
  const issueCache = useMemo(() => readLaundryIssueCache(store.accessCode),
    // The local issues ledger can change independently of StoreData.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.accessCode, issueVersion]);
  const openIssueCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const issue of issueCache.issues) {
      if (!issue.resolvedAt) counts.set(issue.clientRef, (counts.get(issue.clientRef) || 0) + 1);
    }
    return counts;
  }, [issueCache]);
  // Staff follow up and close clothes issues too; each says who did it.
  const canManageIssues = true;
  useEffect(() => {
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === store.accessCode) setIssueVersion(value => value + 1);
    };
    const refresh = () => { void syncLaundryIssues(store.accessCode, true).catch(() => {}); };
    window.addEventListener(LAUNDRY_ISSUES_CHANGED, changed);
    window.addEventListener('online', refresh);
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      window.removeEventListener(LAUNDRY_ISSUES_CHANGED, changed);
      window.removeEventListener('online', refresh);
      window.clearInterval(timer);
    };
  }, [store.accessCode]);
  const [localRecords, setLocalRecords] = useState(() => getLocalLaundryRecords(store.accessCode));
  const [stageBusy, setStageBusy] = useState<string | null>(null);
  // Bundles handed over with one tap a moment ago: the card can lag behind the
  // cloud for a few seconds, and a second tap then handed the same bundle over again.
  const [justHanded, setJustHanded] = useState<Record<string, number>>({});
  const stageSaving = useRef(false);
  const [packingChoices, setPackingChoices] = useState<Record<string, { supplyId: string; quantity: number }>>({});
  const [packingEdit, setPackingEdit] = useState<{ key: string; supplyId: string; quantity: string } | null>(null);
  const trackedSupplies = useMemo(() => (store.supplies || []).filter(item => item.stockCount), [store.supplies]);
  const defaultSupply = trackedSupplies.find(item => item.bagsPerReadyOrder);
  const defaultPacking = useMemo(() => defaultSupply ? {
    supplyId: defaultSupply.id, quantity: defaultSupply.bagsPerReadyOrder || 0,
  } : undefined, [defaultSupply]);
  const [ironingBundle, setIroningBundle] = useState<IroningBundle | null>(null);
  const worker = currentUser?.id && currentUser.role !== 'owner'
    ? (store.staffMembers || []).find(member => member.id === currentUser.id && isPerPieceWorker(member))
    : undefined;
  /** A bundle about to be handed over with money still owed on it. */
  const [pickupAsk, setPickupAsk] = useState<string | null>(null);
  const [collectGuard, setCollectGuard] = useState<DecoratedRecord | null>(null);
  // "Take ₦X" asks how they paid on its own sheet, so Cash and Transfer never sit side by side on the card.
  const [payAsk, setPayAsk] = useState<DecoratedRecord | null>(null);
  /** A bundle being handed over that lists other people who may collect it: who came? */
  const [collectorAsk, setCollectorAsk] = useState<{ record: DecoratedRecord; force: boolean } | null>(null);
  /** The person chosen for the hand-over under way, so the money check after it does not ask again. */
  const handedTo = useRef<{ key: string; name: string } | null>(null);
  // The store as it is now, for an undo tapped seconds after the payment it takes back.
  const latestStore = useRef(store);
  latestStore.current = store;
  /*
   * Anyone who can take a payment here can undo one: a worker who taps
   * Transfer for Cash must be able to put it right at the counter. On a
   * worker's phone the cloud is told too (queueWorkerUndos), and every undo
   * is kept with who did it, so the owner sees it in Sales History.
   */
  const canUndoPayment = true;
  const [undoAsk, setUndoAsk] = useState<{ sales: Sale[]; code: string } | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const undoSaving = useRef(false);
  /** A bundle being paid some in cash and the rest by transfer, and whether it is handed over after. */
  const [splitAsk, setSplitAsk] = useState<{ record: DecoratedRecord; thenCollect: boolean } | null>(null);
  const [splitCash, setSplitCash] = useState('');
  /** Part payment: some of what is owed, typed in, cash or transfer. */
  const [partAsk, setPartAsk] = useState<DecoratedRecord | null>(null);
  const [partAmount, setPartAmount] = useState('');
  const [partCash, setPartCash] = useState('');
  const [partMethod, setPartMethod] = useState<CounterMethod | 'split'>('cash');
  /** The bundle whose list of people who may collect is being changed. */
  const [collectorEdit, setCollectorEdit] = useState<{ record: DecoratedRecord; list: { name: string; phone: string }[] } | null>(null);
  const [ticket, setTicket] = useState<DecoratedRecord | null>(null);
  /** The bundle being moved to another service. */
  const [serviceChange, setServiceChange] = useState<DecoratedRecord | null>(null);
  const [takeBack, setTakeBack] = useState<DecoratedRecord | null>(null);
  /** A bundle taken in under the wrong name, being moved to the right customer. */
  const [customerChange, setCustomerChange] = useState<DecoratedRecord | null>(null);
  /** The card's small menus: Change (service or customer) and More (stage). */
  const [cardMenu, setCardMenu] = useState<{ record: DecoratedRecord; kind: 'change' | 'more' } | null>(null);
  /** The bundle whose whole list of clothes is open. */
  const [openClothes, setOpenClothes] = useState<string | null>(null);
  /** The bundle whose sync cloud was tapped, showing what it means. */
  const [syncNote, setSyncNote] = useState<string | null>(null);
  // What the guide is displaying, straight from the guide rather than guessed.
  const [guideStep, setGuideStep] = useState<string | null>(() => guideStepOnScreen());

  useEffect(() => {
    const onGuideStep = (event: Event) => setGuideStep((event as CustomEvent<string | null>).detail ?? null);
    window.addEventListener(GUIDE_STEP_SIGNAL, onGuideStep);
    setGuideStep(guideStepOnScreen());
    return () => window.removeEventListener(GUIDE_STEP_SIGNAL, onGuideStep);
  }, []);
  /*
   * The list is ordered by what needs attention, which is right at the counter
   * but means a bundle you have just taken in lands wherever its due date puts
   * it - often far enough down that you cannot see it saved. 'newest' is for
   * that moment; 'urgent' stays the default because a late bundle should not
   * slide under everything recorded today.
   */
  const [sortMode, setSortMode] = useState<'urgent' | 'newest'>(() => {
    try { return localStorage.getItem(SORT_KEY) === 'newest' ? 'newest' : 'urgent'; } catch { return 'urgent'; }
  });
  /** Just recorded, so it can be found in a list it does not sit at the top of. */
  const [justRecorded, setJustRecorded] = useState<string | null>(null);

  useEffect(() => {
    const refresh = () => setLocalRecords(getLocalLaundryRecords(store.accessCode));
    refresh();
    window.addEventListener(LAUNDRY_LOCAL_CHANGED_EVENT, refresh);
    window.addEventListener(LAUNDRY_SYNC_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener(LAUNDRY_LOCAL_CHANGED_EVENT, refresh);
      window.removeEventListener(LAUNDRY_SYNC_CHANGED_EVENT, refresh);
    };
  }, [store.accessCode]);

  useEffect(() => {
    // This workspace is kept mounted (hidden) when another tab is active, so a
    // "Record Laundry" / "Laundry Records" control tapped elsewhere can't rely
    // on the initial consumeLaundryWorkspaceView() mount-time read alone — it
    // needs a live broadcast to switch view while already mounted.
    const onWorkspaceViewRequested = (event: Event) => {
      const requested = (event as CustomEvent<LaundryWorkspaceView>).detail;
      if (requested === 'record' || requested === 'records') setView(requested);
      /*
       * The list too, for exactly the same reason.
       *
       * Somebody tapping "2 late" on the home screen has already said what
       * they want to see. The mount-time read cannot serve them, because this
       * workspace is usually already mounted behind another tab - so the
       * filter arrives on the same broadcast the view does, or it arrives
       * never and they land on the whole book again.
       */
      const list = consumeLaundryWorkspaceFilter();
      if (list && FILTERS.some(item => item.id === list)) setFilter(list as RecordFilter);
      const find = consumeLaundryWorkspaceSearch();
      if (find) setSearch(find);
    };
    window.addEventListener(LAUNDRY_INTAKE_OPEN_SIGNAL, onWorkspaceViewRequested);
    return () => window.removeEventListener(LAUNDRY_INTAKE_OPEN_SIGNAL, onWorkspaceViewRequested);
  }, []);

  // Typing must not re-parse every record's metadata on each keystroke.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim().toLowerCase()), 150);
    return () => window.clearTimeout(timer);
  }, [search]);

  // Derive once per data change, not once per render.
  const decorated = useMemo(
    () => mergeLaundryRecords(orders || [], localRecords).map(order => decorateRecord(order, store)),
    [orders, localRecords, store],
  );

  const counts = useMemo(() => ({
    all: decorated.length,
    overdue: decorated.filter(record => record.overdue).length,
    ready: decorated.filter(record => record.stage === 'ready').length,
    active: decorated.filter(record => !LAUNDRY_SETTLED_STAGES.includes(record.stage)).length,
    collected: decorated.filter(record => record.stage === 'collected').length,
  }), [decorated]);

  /** Whose work to list. null is everyone. */
  const [recordedBy, setRecordedBy] = useState<string | null>(null);

  // A tapped notification about one bundle: show that bundle, whatever list or search was left on.
  const noticeFocus = useNoticeFocus();
  const focusedJob = noticeFocus?.key.startsWith('job:') ? noticeFocus.key.slice(4) : null;
  const handledJob = useRef<string | null>(null);
  useEffect(() => {
    if (!focusedJob) { handledJob.current = null; return; }
    if (handledJob.current === focusedJob) return;
    const record = decorated.find(item => item.clientRef === focusedJob);
    if (!record) return;
    handledJob.current = focusedJob;
    setView('records');
    setFilter('all');
    setRecordedBy(null);
    setSearch(record.tagCode);
  }, [focusedJob, decorated]);

  const visibleRecords = useMemo(() => {
    const matchesFilter = (record: DecoratedRecord) => {
      if (filter === 'overdue') return record.overdue;
      if (filter === 'ready') return record.stage === 'ready';
      if (filter === 'active') return !LAUNDRY_SETTLED_STAGES.includes(record.stage);
      if (filter === 'collected') return record.stage === 'collected';
      return true;
    };

    // Person, then stage, then text. Choosing a person narrows the list; it
    // never decides who is allowed to look.
    return byContributor(decorated, recordedBy)
      .filter(record => matchesFilter(record) && (!debouncedSearch || record.searchText.includes(debouncedSearch)))
      .sort((a, b) => {
        // Newest is a flat recency order on purpose: banding it by urgency
        // first would put the bundle just recorded back down the list, which
        // is the whole thing this mode exists to avoid.
        if (sortMode === 'newest') return b.createdAt - a.createdAt;
        // Emergency jobs still to do come first.
        const rushed = (r: DecoratedRecord) => Number(r.order?.service_metadata?.emergency_fee) > 0 && !LAUNDRY_SETTLED_STAGES.includes(r.stage);
        if (rushed(a) !== rushed(b)) return rushed(a) ? -1 : 1;
        const rank = urgencyRank(a) - urgencyRank(b);
        if (rank !== 0) return rank;
        // Collected bundles have no due time left: newest first, not the
        // oldest from months ago at the top of the pile.
        if (a.stage === 'collected' && b.stage === 'collected') return b.createdAt - a.createdAt;
        if (a.promisedAt !== b.promisedAt) {
          if (a.promisedAt === null) return 1;
          if (b.promisedAt === null) return -1;
          return a.promisedAt - b.promisedAt;
        }
        return b.createdAt - a.createdAt;
      });
  }, [decorated, filter, debouncedSearch, recordedBy, sortMode]);

  /*
   * Find the bundle just recorded, and mark it for six seconds.
   *
   * Two things had to be got right, and both were wrong first time.
   *
   * The effect must not depend on the record list: the workspace re-reads
   * local records on a timer, so that array gets a fresh identity every poll,
   * which re-ran the effect, cancelled the countdown and started a new one.
   * The mark never cleared. Waiting for the row is a retry, not a dependency.
   *
   * And the six seconds must start when the row is on screen, not when the
   * bundle was saved. The receipt sits in between, and a merchant reading it
   * is not looking at the list - by the time they opened it the mark had
   * already expired.
   */
  useEffect(() => {
    if (!justRecorded || view !== 'records') return;
    let cancelled = false;
    let tries = 0;
    let clear: ReturnType<typeof setTimeout> | undefined;

    const findAndShow = () => {
      if (cancelled) return;
      const row = document.querySelector(`[data-client-ref="${justRecorded}"]`);
      if (row) {
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        clear = setTimeout(() => setJustRecorded(null), 6000);
        return;
      }
      // The list may still be rendering. Give it a few frames, then let go
      // rather than searching for a row that is filtered out of view.
      if (tries++ < 40) requestAnimationFrame(findAndShow);
    };

    requestAnimationFrame(findAndShow);
    return () => { cancelled = true; if (clear) clearTimeout(clear); };
  }, [justRecorded, view]);

  /**
   * What has been taken in today, newest first.
   *
   * Deliberately not the filtered list: this answers "did that save?", which
   * should not depend on which stage tab or search term is set on a screen the
   * merchant is not even looking at.
   */
  const recordedToday = useMemo(() => {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    return decorated
      .filter(record => record.createdAt >= midnight.getTime())
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [decorated]);

  const runCount = useMemo(() => {
    const runs = decorated.filter(record =>
      record.fulfillment === 'pickup'
        ? record.runStatus !== 'picked_up'
        : record.fulfillment === 'delivery'
          && record.runStatus !== 'delivered'
          && (record.stage === 'ready' || record.runStatus === 'out_for_delivery'),
    );
    return runs.length;
  }, [decorated]);

  const changeView = (next: LaundryWorkspaceView) => {
    requestLaundryWorkspace(next);
    setView(next);
    /*
     * Land at the top of the new tab.
     *
     * Switching used to keep whatever scroll position the last tab had, so
     * moving from a long record list to the intake form dropped you into the
     * middle of it and the page appeared to lurch. Skipped when a bundle has
     * just been recorded, because that view is about to scroll deliberately to
     * the row it belongs to.
     */
    if (!justRecorded) window.scrollTo({ top: 0, behavior: 'auto' });
  };

  /** The tag code, copied to paste into a chat or a search. */
  const copyTag = useCallback(async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      showToast(`${code} copied`);
    } catch {
      showToast('Could not copy. Hold the code to copy it.', 'error');
    }
  }, []);

  const sendWhatsApp = useCallback((order: any) => {
    if (!openLaundryWhatsApp(store, order)) showToast('This laundry record does not have a valid phone number', 'error');
  }, [store]);

  /**
   * Takes what is still owed on a bundle, at the counter.
   *
   * The whole balance at once is what actually happens at handover — a
   * customer collecting their clothes pays the rest. Part payments are still
   * possible at drop-off, so this does not need to ask for an amount and slow
   * the queue down.
   */
  const takingPayment = useRef(false);
  const paymentDetails = useCallback((record: DecoratedRecord) => ({
    clientRef: record.clientRef,
    tagCode: record.tagCode,
    customerName: record.customerName,
    customerPhone: record.customerPhone,
    serviceId: String(record.order?.order_items?.[0]?.product_id || record.serviceName),
    serviceName: record.serviceName,
    total: record.total,
    laterPayment: true,
    takenBy: currentUser?.name,
    takenByRole: currentUser?.role,
    takenById: currentUser?.id,
  }), [currentUser]);
  const collectPayment = useCallback(async (record: DecoratedRecord, method: CounterMethod | 'split', cashPart = 0, amount?: number): Promise<boolean> => {
    if (record.balance <= 0 || takingPayment.current) return false;
    // A part payment is less than the balance; never more than it.
    const paying = amount ?? record.balance;
    if (!Number.isFinite(paying) || paying <= 0 || paying > record.balance) return false;
    const paymentFor = paymentDetails(record);
    const cash = method === 'split' ? Math.min(paying, Math.max(0, cashPart)) : 0;
    const transfer = method === 'split' ? Math.round((paying - cash) * 100) / 100 : 0;
    // onUpdate only moves React state; without saveStore the payment is lost
    // on the next reload, which for money is the worst possible failure.
    const next = method === 'split'
      ? recordSplitLaundryPayment(store, { ...paymentFor, cash, transfer })
      : recordLaundryPayment(store, { ...paymentFor, amountPaid: paying, method });
    takingPayment.current = true;
    try {
      await saveStoreDurably(next);
    } catch {
      showToast('Payment could not be saved on this phone. Try again.', 'error');
      return false;
    } finally {
      takingPayment.current = false;
    }
    onUpdate(next);
    const how = method === 'split'
      ? `(₦${cash.toLocaleString()} cash, ₦${transfer.toLocaleString()} transfer)`
      : method === 'cash' ? 'in cash' : 'by transfer';
    const left = record.balance - paying;
    const said = `₦${paying.toLocaleString()} received ${how} for ${record.tagCode}${left > 0 ? ` · ₦${left.toLocaleString()} left to pay` : ''}`;
    const sales = next.sales.slice(store.sales.length);
    if (canUndoPayment && sales.length) {
      showToast(said + ' · Tap to undo', 'success', 8000, () => setUndoAsk({ sales, code: record.tagCode }));
    } else {
      showToast(said);
    }
    return true;
  }, [store, onUpdate, paymentDetails, canUndoPayment]);

  const undoPayment = async (reason: UndoReason) => {
    if (!undoAsk || undoSaving.current || takingPayment.current) return;
    const current = latestStore.current;
    const by = { name: currentUser?.name || 'Owner', role: currentUser?.role || 'owner' };
    let next = current;
    for (const sale of undoAsk.sales) {
      const reversed = reverseLaundryPayment(next, sale.id, by, reason);
      if (next === reversed) {
        showToast('This payment has changed. Open the latest transaction to review it.', 'error');
        return;
      }
      next = reversed;
    }
    undoSaving.current = true;
    takingPayment.current = true;
    setUndoBusy(true);
    try {
      await saveStoreDurably(next);
      // A worker's payment the cloud already has is taken back there too.
      if (queueWorkerUndos(current, undoAsk.sales, reason)) void sendWorkerRecords(next).catch(() => {});
      onUpdate(next);
      setUndoAsk(null);
      showToast('Payment undone. Take the payment again the right way.');
    } catch {
      showToast('The payment change could not be saved on this phone.', 'error');
    } finally {
      undoSaving.current = false;
      takingPayment.current = false;
      setUndoBusy(false);
    }
  };

  /**
   * Handing the clothes back is the last moment anyone can ask for the money.
   *
   * Nothing checked the balance here. The badge and the "Take" button were on
   * the row, but at a busy counter nobody reads a row - you hand over the
   * bundle, tap Collected, and find out days later that it was never paid in
   * full. So the app asks, once, at the only moment it still matters.
   *
   * Deliberately not a hard block: a shop that cannot hand a regular their
   * clothes because the app refuses is worse than the problem. "Hand over
   * unpaid" stays available, and the balance stays on the books.
   */
  const changeStage = useCallback(async (record: DecoratedRecord, stage: LaundryWorkflowStage, force = false) => {
    if ((record.pickups.length && !LAUNDRY_SETTLED_STAGES.includes(stage))
      || (stage === 'collected' && record.order._pickupSyncError)) return;
    // Somebody else may collect this one, so ask who came before anything else.
    if (stage === 'collected' && (record.collectors || []).length > 0 && handedTo.current?.key !== record.key) {
      setCollectorAsk({ record, force });
      return;
    }
    if (stage === 'collected' && record.balance > 0 && !force) {
      setCollectGuard(record);
      return;
    }
    if (stageSaving.current) return;
    stageSaving.current = true;
    setStageBusy(record.key);
    try {
      const choice = packingChoices[record.key] || defaultPacking;
      const packing = stage === 'ready' && choice && !readLaundryPacking(record.order.service_metadata?.packing)
        ? { ...choice, at: new Date().toISOString() } : undefined;
      const options = packing || (stage === 'collected' && record.pickups.length) ? {
        packing,
        cloudRecord: orderToLaundryRecord(record.order, store.accessCode),
      } : undefined;
      const accepted = await updateLaundryOrderStage(store.accessCode, record.order, stage, options);
      if (!accepted) {
        showToast('Could not update this laundry stage. Check your connection and try again.', 'error');
        return;
      }
      showToast(`${record.tagCode} marked ${LAUNDRY_WORKFLOW_STAGES.find(item => item.id === stage)?.label || stage}`);
      // Marking it ready is when somebody should remember to ask, before the
      // customer is standing there with their hand out for the bag.
      if (stage === 'ready' && record.balance > 0) {
        showToast(
          `${record.customerName} still owes ₦${record.balance.toLocaleString()} — ask for it at collection.`,
          'warning',
        );
      }
    } finally {
      stageSaving.current = false;
      setStageBusy(null);
      // The hand-over is over either way; the next one asks afresh.
      if (stage === 'collected') handedTo.current = null;
    }
  }, [defaultPacking, packingChoices, store.accessCode]);

  /*
   * One tap at the counter, once. A tap that came by mistake (it sits beside the
   * stage button) can be taken back from the note for a few seconds.
   */
  const handOverNow = async (record: DecoratedRecord) => {
    if (Date.now() - (justHanded[record.key] || 0) < 30_000) return;
    const from = record.stage;
    setJustHanded(map => ({ ...map, [record.key]: Date.now() }));
    await changeStage(record, 'ready');
    await changeStage({ ...record, stage: 'ready' }, 'collected');
    // Unpaid or collected by someone else, a question is open instead, and nothing is handed over yet.
    if (record.balance > 0 || (record.collectors || []).length > 0) return;
    showToast(`${record.tagCode} handed over. Tap here to undo`, 'info', 6_000, () => {
      setJustHanded(map => { const { [record.key]: _gone, ...rest } = map; return rest; });
      changeStage({ ...record, stage: 'collected' }, from);
    });
  };

  const recordPickup = async (record: DecoratedRecord, lines: PickupLine[], collectedBy: string, payment?: PickupPayment) => {
    if (stageSaving.current || takingPayment.current) return 'A change is already saving. Try again.';
    takingPayment.current = true;
    stageSaving.current = true;
    setStageBusy(record.key);
    try {
      const current = latestStore.current;
      const fresh = decorateRecord(record.order, current);
      if (payment && payment.amount > fresh.balance) return 'The balance changed. Check the amount and try again.';
      const at = new Date().toISOString();
      const details = { ...paymentDetails(record), at };
      const next = !payment ? current : payment.method === 'split'
        ? recordSplitLaundryPayment(current, { ...details, cash: payment.cash, transfer: checkSplit(fresh.balance, payment.amount, payment.cash).transfer })
        : recordLaundryPayment(current, { ...details, amountPaid: payment.amount, method: payment.method });
      const observed = { ...orderToLaundryRecord(record.order, current.accessCode), clientRef: record.clientRef };
      const saved = await savePartialLaundryPickup(current.accessCode, observed, {
        id: crypto.randomUUID(), at, lines, by: currentUser?.name, collectedBy: collectedBy || undefined,
      }, payment ? pairedWrite => saveStoreDurably(next, { pairedWrite }) : undefined);
      if (!saved) return 'The remaining pieces changed. Check the order before recording pickup.';
      if (payment) onUpdate(next);
      setPickupAsk(null);
      showToast('Pickup recorded. The remaining pieces are still ready.');
      return;
    } catch {
      return 'Could not save this pickup on the phone. Try again.';
    } finally {
      takingPayment.current = false;
      stageSaving.current = false;
      setStageBusy(null);
    }
  };

  const settleAndCollect = async (record: DecoratedRecord, method: CounterMethod | 'split', cashPart = 0) => {
    if (!(await collectPayment(record, method, cashPart))) return;
    setCollectGuard(null);
    changeStage(record, 'collected', true);
  };

  const pickupRecord = decorated.find(record => record.key === pickupAsk && record.stage === 'ready');
  return (
    <div className="space-y-4 pt-1">
      {reportIssue && <ReportLaundryIssue key={reportIssue.clientRef} code={store.accessCode} order={reportIssue}
        actor={currentUser?.name || 'Owner'} onClose={() => setReportIssue(null)} />}
      {issueScope !== null && <LaundryIssuesList code={store.accessCode}
        issues={issueScope === '' ? issueCache.issues : issueCache.issues.filter(item => item.clientRef === issueScope)}
        pendingIds={new Set(issueCache.pending.map(change => change.issue.id))} syncError={issueCache.syncError}
        staff={(store.staffMembers || []).map(person => ({ id: person.id, name: person.name }))}
        canManage={canManageIssues} onClose={() => setIssueScope(null)} />}
      {undoAsk && canUndoPayment && <UndoPaymentSheet key={undoAsk.sales[0].id} store={store} sales={undoAsk.sales}
        code={undoAsk.code} busy={undoBusy} onCancel={() => setUndoAsk(null)} onConfirm={reason => void undoPayment(reason)} />}
      {pickupRecord && <PartialPickupSheet
        pieces={pickupRecord.pickupPieces.filter(piece => piece.remaining > 0)}
        balance={pickupRecord.balance}
        collectors={pickupRecord.collectors || []}
        onClose={() => setPickupAsk(null)}
        onSave={(lines, collectedBy, payment) => recordPickup(pickupRecord, lines, collectedBy, payment)}
      />}
      {packingEdit && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-background/80 p-4">
          <form role="dialog" aria-label="Change packing" className="w-full max-w-sm rounded-2xl border border-border bg-card p-5 space-y-3" onSubmit={event => {
            event.preventDefault();
            const quantity = Number(packingEdit.quantity);
            if (packingEdit.supplyId && (!packingEdit.quantity.trim() || !stockUnits(quantity) || quantity === 0)) {
              showToast('Enter how many were used or choose No supplies used.', 'error');
              return;
            }
            setPackingChoices(previous => ({ ...previous, [packingEdit.key]: { supplyId: packingEdit.supplyId, quantity: packingEdit.supplyId ? quantity : 0 } }));
            setPackingEdit(null);
          }}>
            <h3 className="font-display font-black">Change packing</h3>
            <label className="block text-sm">Supply<select autoFocus value={packingEdit.supplyId} onChange={event => setPackingEdit({ ...packingEdit, supplyId: event.target.value })} className="block w-full border border-border bg-card rounded-xl p-2">
              <option value="">No supplies used</option>
              {trackedSupplies.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            {packingEdit.supplyId && <label className="block text-sm">Quantity<input inputMode="numeric" value={packingEdit.quantity} onChange={event => setPackingEdit({ ...packingEdit, quantity: event.target.value })} className="block w-full border border-border bg-card rounded-xl p-2" /></label>}
            <div className="flex gap-2">
              <button type="submit" className="flex-1 h-10 rounded-xl bg-primary text-primary-foreground font-bold">Use this</button>
              <button type="button" onClick={() => setPackingEdit(null)} className="flex-1 h-10 rounded-xl border border-border font-bold">Cancel</button>
            </div>
          </form>
        </div>
      )}
      {ironingBundle && worker && <ConfirmIroning store={store} worker={worker} bundle={ironingBundle} onUpdate={onUpdate} onClose={() => setIroningBundle(null)} />}
      {serviceChange && (
        <ChangeServiceSheet store={store} record={serviceChange} onUpdate={onUpdate} onClose={() => setServiceChange(null)} />
      )}
      {takeBack && <TakeBackSheet store={store} record={takeBack} onUpdate={onUpdate} onClose={() => setTakeBack(null)} />}
      {customerChange && (
        <ChangeCustomerSheet store={store} record={customerChange} onUpdate={onUpdate} onClose={() => setCustomerChange(null)} />
      )}
      {/* The card's two small menus. Change: the service or the customer.
          More: the stage list, for a bundle that needs to jump or go back. */}
      {cardMenu && (() => {
        const { record, kind } = cardMenu;
        const close = () => setCardMenu(null);
        const row = 'w-full flex items-center gap-3 px-1 py-3 border-b border-border last:border-0 text-sm font-display font-bold text-left disabled:opacity-40';
        return (
          <div
            className="fixed inset-0 z-[90] bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
            onClick={close}
            role="dialog"
            aria-label={kind === 'change' ? `Change ${record.tagCode}` : `More for ${record.tagCode}`}
          >
            <div className="w-full sm:max-w-sm rounded-3xl bg-card border border-border px-5 pb-4 text-left" onClick={event => event.stopPropagation()}>
              <SheetHandle onClose={close} />
              <p className="text-[10px] uppercase font-black tracking-wider text-muted-foreground mt-1">{record.tagCode} · {record.customerName}</p>
              {kind === 'change' ? (
                <>
                  <h3 className="font-display font-black text-lg leading-tight mt-0.5 mb-1">Change</h3>
                  {/* Tagged as the wrong service - full service for
                      clothes that only came to be ironed. Until handed over. */}
                  {record.stage !== 'collected' && (
                    <button type="button" onClick={() => { close(); setServiceChange(record); }} className={row}>
                      <Shirt className="w-4 h-4 text-primary" /> Change service
                    </button>
                  )}
                  {/* Came back for the clothes before the work was done: refund, hand back, keep the record. */}
                  {record.stage !== 'collected' && (
                    <button type="button" onClick={() => { close(); setTakeBack(record); }} className={row}>
                      <Undo2 className="w-4 h-4 text-primary" /> Customer took it back
                    </button>
                  )}
                  {/* Taken in under the wrong name: moved to the right
                      customer, with what was paid and what is owed. Staff
                      too; the cloud keeps who moved it and you are told. */}
                  <button type="button" onClick={() => { close(); setCustomerChange(record); }} className={row}>
                    <UserRound className="w-4 h-4 text-primary" /> Change customer
                  </button>
                </>
              ) : (
                <>
                  <h3 className="font-display font-black text-lg leading-tight mt-0.5 mb-1">Stage</h3>
                  {/* Every stage, so a bundle can be corrected. */}
                  <div role="radiogroup" aria-label="Stage">
                    {LAUNDRY_WORKFLOW_STAGES.map(stage => (
                      <button
                        key={stage.id}
                        type="button"
                        role="radio"
                        aria-checked={record.stage === stage.id}
                        disabled={stageBusy === record.key || (record.pickups.length > 0 && !LAUNDRY_SETTLED_STAGES.includes(stage.id))}
                        onClick={() => { close(); if (stage.id !== record.stage) changeStage(record, stage.id); }}
                        className={row}
                      >
                        {record.stage === stage.id
                          ? <Check className="w-4 h-4 text-primary" />
                          : <span className="w-4 h-4 rounded-full border border-border" aria-hidden="true" />}
                        {stage.label}
                      </button>
                    ))}
                  </div>
                  {/* The whole history; the card shows only the newest step. */}
                  {(() => {
                    const history = bundleTimeline(record);
                    if (history.length === 0) return null;
                    return (
                      <>
                        <h3 className="font-display font-black text-lg leading-tight mt-4 mb-1">Who did what</h3>
                        <ol aria-label="Who did what" className="space-y-1.5 text-xs">
                          {history.map(step => (
                            <li key={`${step.label}-${step.at}`} className="flex justify-between gap-3">
                              <span className="min-w-0"><b className="font-semibold">{step.label}</b><span className="text-muted-foreground">{step.by ? ` · ${step.by}` : ''}</span></span>
                              <span className="shrink-0 text-muted-foreground">{shortWhen(step.at)}</span>
                            </li>
                          ))}
                        </ol>
                      </>
                    );
                  })()}
                </>
              )}
            </div>
          </div>
        );
      })()}
      {ticket && (
        <ClaimTicket
          store={store}
          record={{
            tagCode: ticket.tagCode,
            customerName: ticket.customerName,
            serviceName: ticket.serviceName,
            pieceCount: ticket.pieceCount,
            garmentSummary: ticket.garmentSummary,
            total: ticket.total,
            // The balance the record carries, so the customer's copy and the
            // counter's screen cannot disagree about what is left to pay.
            amountPaid: ticket.total - ticket.balance,
            promisedFor: ticket.promisedAt ? new Date(ticket.promisedAt).toISOString() : undefined,
            recordedByName: ticket.recordedByName,
            payments: ticket.payments,
          }}
          onClose={() => setTicket(null)}
        />
      )}

      {partAsk && (() => {
        const record = partAsk;
        const typed = Math.round(Number(partAmount) || 0);
        const tooMuch = typed > record.balance;
        const cash = Number(partCash);
        const split = checkSplit(record.balance, typed, cash);
        const splitIncomplete = partMethod === 'split' && (split.error || cash <= 0 || split.transfer <= 0);
        const take = async () => {
          if (typed <= 0) { showToast('Type the amount they paid.', 'error'); return; }
          if (tooMuch) { showToast(`That is more than the ₦${record.balance.toLocaleString()} owed.`, 'error'); return; }
          if (splitIncomplete) { showToast(split.error || 'Enter cash and transfer amounts greater than zero.', 'error'); return; }
          if (await collectPayment(record, partMethod, cash, typed)) setPartAsk(null);
        };
        return (
          <div
            className="fixed inset-0 z-[90] bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
            onClick={() => setPartAsk(null)}
            role="dialog"
            aria-label="Part payment"
          >
            <div className="w-full sm:max-w-sm rounded-3xl bg-card border border-border p-5 space-y-3 text-left" onClick={event => event.stopPropagation()}>
              <div>
                <p className="text-[10px] uppercase font-black tracking-wider text-muted-foreground">Part payment</p>
                <h3 className="font-display font-black text-lg leading-tight mt-0.5">{record.customerName} owes ₦{record.balance.toLocaleString()}</h3>
                <p className="text-xs text-muted-foreground mt-1">{record.tagCode} · {record.serviceName}</p>
              </div>
              <label className="block rounded-xl border border-border bg-surface-2 px-3 py-2">
                <span className="block text-[10px] text-muted-foreground">Amount paid now</span>
                <span className="flex items-center gap-1"><span className="font-black text-lg">₦</span><input autoFocus inputMode="numeric" value={partAmount} onChange={event => setPartAmount(event.target.value.replace(/[^0-9]/g, ''))} placeholder="0" aria-label="Amount paid now" className="w-full bg-transparent outline-none font-black text-lg" /></span>
              </label>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Paid by">
                {(['cash', 'transfer', 'split'] as const).map(method => (
                  <button
                    key={method}
                    type="button"
                    role="radio"
                    aria-checked={partMethod === method}
                    onClick={() => setPartMethod(method)}
                    className={`h-10 rounded-xl text-sm font-display font-bold flex items-center justify-center gap-1.5 border transition ${partMethod === method ? 'border-primary text-primary bg-primary/10' : 'border-border bg-surface-2'}`}
                  >
                    {method === 'split' ? 'Cash + transfer' : methodLabel(method)}
                  </button>
                ))}
              </div>
              {partMethod === 'split' && (
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <label className="rounded-xl border border-border p-2">
                    Cash
                    <input aria-label="Cash part of this payment" inputMode="numeric" value={partCash} onChange={event => setPartCash(event.target.value.replace(/[^0-9]/g, ''))} className="block w-full bg-transparent" />
                  </label>
                  <div className="rounded-xl border border-border p-2">Transfer<br />₦{split.transfer.toLocaleString()}</div>
                </div>
              )}
              {tooMuch
                ? <p className="text-[11px] text-destructive font-bold">That is more than the ₦{record.balance.toLocaleString()} owed.</p>
                : typed > 0 && <p className="text-sm" data-part-left>Left to pay after this: <span className="font-black">₦{(record.balance - typed).toLocaleString()}</span></p>}
              <button
                type="button"
                onClick={take}
                className="w-full h-11 rounded-xl bg-primary text-primary-foreground font-display font-black text-sm active:scale-95 transition"
              >
                {typed > 0 && !tooMuch ? `Record ₦${typed.toLocaleString()}` : 'Record payment'}
              </button>
              <button
                type="button"
                onClick={() => setPartAsk(null)}
                className="w-full h-10 rounded-xl text-xs font-display font-bold text-muted-foreground hover:text-foreground transition"
              >
                Cancel
              </button>
            </div>
          </div>
        );
      })()}

      {splitAsk && (() => {
        const { record, thenCollect } = splitAsk;
        const check = checkSplit(record.balance, record.balance, Number(splitCash) || 0);
        const take = async () => {
          if (check.error) { showToast(check.error, 'error'); return; }
          setSplitAsk(null);
          if (thenCollect) await settleAndCollect(record, 'split', Number(splitCash) || 0);
          else await collectPayment(record, 'split', Number(splitCash) || 0);
        };
        return (
          <div
            className="fixed inset-0 z-[90] bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
            onClick={() => setSplitAsk(null)}
            role="dialog"
            aria-label="Cash and transfer"
          >
            <div className="w-full sm:max-w-sm rounded-3xl bg-card border border-border p-5 space-y-3 text-left" onClick={event => event.stopPropagation()}>
              <div>
                <p className="text-[10px] uppercase font-black tracking-wider text-muted-foreground">Cash + transfer</p>
                <h3 className="font-display font-black text-lg leading-tight mt-0.5">{record.customerName} owes ₦{record.balance.toLocaleString()}</h3>
                <p className="text-xs text-muted-foreground mt-1">{record.tagCode} · {record.serviceName}</p>
              </div>
              <div className="grid grid-cols-2 gap-2" data-split>
                <label className="rounded-xl border border-border bg-surface-2 px-3 py-2">
                  <span className="block text-[10px] text-muted-foreground">Cash</span>
                  <span className="flex items-center gap-1"><span className="font-black">₦</span><input autoFocus inputMode="numeric" value={splitCash} onChange={event => setSplitCash(event.target.value.replace(/[^0-9]/g, ''))} placeholder="0" aria-label="Cash part" className="w-full bg-transparent outline-none font-bold" /></span>
                </label>
                <div className="rounded-xl border border-border bg-surface-2/50 px-3 py-2">
                  <span className="block text-[10px] text-muted-foreground">Transfer (worked out)</span>
                  <span className="font-bold">₦{check.transfer.toLocaleString()}</span>
                </div>
              </div>
              {check.error && <p className="text-[11px] text-destructive font-bold">{check.error}</p>}
              <button
                type="button"
                onClick={take}
                className="w-full h-11 rounded-xl bg-primary text-primary-foreground font-display font-black text-sm active:scale-95 transition"
              >
                Take ₦{record.balance.toLocaleString()}{thenCollect ? ' and hand over' : ''}
              </button>
              <button
                type="button"
                onClick={() => setSplitAsk(null)}
                className="w-full h-10 rounded-xl text-xs font-display font-bold text-muted-foreground hover:text-foreground transition"
              >
                Cancel
              </button>
            </div>
          </div>
        );
      })()}

      {collectorAsk && (
        <div
          className="fixed inset-0 z-[90] bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
          onClick={() => setCollectorAsk(null)}
          role="dialog"
          aria-label="Who is collecting"
        >
          <div className="w-full sm:max-w-sm rounded-3xl bg-card border border-border p-5 space-y-3 text-left" onClick={event => event.stopPropagation()}>
            <div>
              <p className="text-[10px] uppercase font-black tracking-wider text-primary">Handing over {collectorAsk.record.tagCode}</p>
              <h3 className="font-display font-black text-lg leading-tight mt-0.5">Who is collecting?</h3>
            </div>
            <div className="space-y-2">
              {[
                { name: collectorAsk.record.customerName, detail: 'The customer', isCustomer: true },
                ...(collectorAsk.record.collectors || []).map(person => ({ name: person.name, detail: person.phone || 'Allowed to collect', isCustomer: false })),
              ].map(person => (
                <button
                  key={`${person.isCustomer ? 'customer' : 'other'}-${person.name}`}
                  type="button"
                  onClick={() => {
                    const { record, force } = collectorAsk;
                    setLocalLaundryCollectedBy(String(store.accessCode || ''), record.clientRef, person.isCustomer ? '' : person.name);
                    handedTo.current = { key: record.key, name: person.name };
                    setCollectorAsk(null);
                    changeStage(record, 'collected', force);
                  }}
                  className="w-full min-h-11 px-3 py-2 rounded-xl bg-surface-2 border border-border text-left active:scale-[0.99] transition"
                >
                  <span className="block font-display font-black text-sm">{person.name}</span>
                  <span className="block text-[11px] text-muted-foreground">{person.detail}</span>
                </button>
              ))}
              <button type="button" onClick={() => setCollectorAsk(null)} className="w-full h-10 rounded-xl text-xs font-display font-bold text-muted-foreground hover:text-foreground transition">
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {collectorEdit && (
        <div
          className="fixed inset-0 z-[90] bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
          onClick={() => setCollectorEdit(null)}
          role="dialog"
          aria-label="Who may collect"
        >
          <div className="w-full sm:max-w-sm rounded-3xl bg-card border border-border p-5 space-y-3 text-left" onClick={event => event.stopPropagation()}>
            <div>
              <p className="text-[10px] uppercase font-black tracking-wider text-primary">{collectorEdit.record.tagCode} · {collectorEdit.record.customerName}</p>
              <h3 className="font-display font-black text-lg leading-tight mt-0.5">Who else may collect?</h3>
            </div>
            {collectorEdit.list.map((person, index) => (
              <div key={index} className="flex gap-1.5">
                <input
                  value={person.name}
                  onChange={event => { const name = event.target.value; setCollectorEdit(edit => edit && { ...edit, list: edit.list.map((entry, at) => at === index ? { ...entry, name } : entry) }); }}
                  placeholder="Name"
                  aria-label={`Collector ${index + 1} name`}
                  className="flex-1 min-w-0 h-10 px-2.5 rounded-lg bg-surface-2 border border-border text-sm"
                />
                <input
                  value={person.phone}
                  onChange={event => { const phone = event.target.value; setCollectorEdit(edit => edit && { ...edit, list: edit.list.map((entry, at) => at === index ? { ...entry, phone } : entry) }); }}
                  placeholder="Phone (optional)"
                  inputMode="tel"
                  aria-label={`Collector ${index + 1} phone`}
                  className="w-32 h-10 px-2.5 rounded-lg bg-surface-2 border border-border text-sm"
                />
                <button
                  type="button"
                  onClick={() => setCollectorEdit(edit => edit && { ...edit, list: edit.list.filter((_, at) => at !== index) })}
                  aria-label={`Remove collector ${index + 1}`}
                  className="w-10 h-10 shrink-0 rounded-lg flex items-center justify-center text-muted-foreground text-lg"
                >
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setCollectorEdit(edit => edit && { ...edit, list: [...edit.list, { name: '', phone: '' }] })}
              className="text-[11px] font-display font-bold text-primary"
            >
              + Another person
            </button>
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={() => setCollectorEdit(null)} className="flex-1 h-11 rounded-xl bg-surface-2 border border-border text-xs font-display font-bold">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const saved = setLocalLaundryCollectors(String(store.accessCode || ''), collectorEdit.record.clientRef, collectorEdit.list);
                  if (!saved) {
                    showToast('This bundle was taken in on another phone, so who may collect it is kept there.', 'info');
                    return;
                  }
                  setCollectorEdit(null);
                  showToast('Saved', 'success');
                }}
                className="flex-1 h-11 rounded-xl bg-primary text-primary-foreground text-xs font-display font-black"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {payAsk && (
        <div className="fixed inset-0 z-[90] bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-4" onClick={() => setPayAsk(null)} role="dialog" aria-label="How did they pay">
          <div className="w-full sm:max-w-sm rounded-3xl bg-card border border-border p-5 space-y-3 text-left" onClick={event => event.stopPropagation()}>
            <p className="text-xs font-bold text-muted-foreground">{payAsk.tagCode} · {payAsk.customerName}</p>
            <h3 className="font-display font-black text-xl leading-tight">How did they pay ₦{payAsk.balance.toLocaleString()}?</h3>
            {(['cash', 'transfer'] as const).map(method => (
              <button key={method} type="button" disabled={takingPayment.current}
                onClick={() => { const record = payAsk; setPayAsk(null); collectPayment(record, method); }}
                className={`w-full h-16 rounded-2xl ${method === 'cash' ? 'bg-emerald-600' : 'bg-blue-600'} text-white font-display font-black text-lg active:scale-95 transition flex items-center justify-center gap-2`}>
                {method === 'cash' ? <Banknote className="w-6 h-6" /> : <Landmark className="w-6 h-6" />} {methodLabel(method)}
              </button>
            ))}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button type="button" onClick={() => { const record = payAsk; setPayAsk(null); setSplitCash(''); setSplitAsk({ record, thenCollect: false }); }}
                className="h-12 rounded-xl bg-surface-2 border border-border font-display font-bold text-sm">Cash + transfer</button>
              <button type="button" onClick={() => { const record = payAsk; setPayAsk(null); setPartAmount(''); setPartCash(''); setPartMethod('cash'); setPartAsk(record); }}
                className="h-12 rounded-xl bg-surface-2 border border-border font-display font-bold text-sm">Part payment</button>
            </div>
            <button type="button" onClick={() => setPayAsk(null)} className="w-full h-10 text-xs font-display font-bold text-muted-foreground">Cancel</button>
          </div>
        </div>
      )}

      {collectGuard && (
        <div
          className="fixed inset-0 z-[90] bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-4"
          onClick={() => { setCollectGuard(null); handedTo.current = null; }}
          role="dialog"
          aria-label="Money still owed"
        >
          <div
            className="w-full sm:max-w-sm rounded-3xl bg-card border border-border p-5 space-y-4 text-left"
            onClick={event => event.stopPropagation()}
          >
            <div>
              <p className="text-[10px] uppercase font-black tracking-wider text-destructive">Before you hand it over</p>
              <h3 className="font-display font-black text-lg leading-tight mt-0.5">
                {collectGuard.customerName} still owes ₦{collectGuard.balance.toLocaleString()}
              </h3>
              <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">
                {collectGuard.tagCode} · {collectGuard.serviceName} · ₦{collectGuard.total.toLocaleString()} total
              </p>
            </div>

            <div className="space-y-2">
              {/* Two buttons where there was one: saying how it was paid is the
                  same tap that took the money before. */}
              <p className="text-xs font-bold">Take ₦{collectGuard.balance.toLocaleString()} and hand over. Paid by:</p>
              <div className="grid grid-cols-2 gap-2">
                {(['cash', 'transfer'] as const).map(method => (
                  <button
                    key={method}
                    type="button"
                    onClick={() => settleAndCollect(collectGuard, method)}
                    className={`h-11 rounded-xl ${method === 'cash' ? 'bg-emerald-600' : 'bg-blue-600'} text-white font-display font-black text-sm active:scale-95 transition flex items-center justify-center gap-1.5`}
                  >
                    {method === 'cash' ? <Banknote className="w-4 h-4" /> : <Landmark className="w-4 h-4" />} {methodLabel(method)}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => { setSplitCash(''); setSplitAsk({ record: collectGuard, thenCollect: true }); }}
                className="w-full h-11 rounded-xl bg-primary/15 border border-primary/40 text-primary font-display font-black text-sm active:scale-95 transition"
              >
                Cash + transfer
              </button>
              <button
                type="button"
                onClick={() => { const record = collectGuard; setCollectGuard(null); changeStage(record, 'collected', true); }}
                className="w-full h-11 rounded-xl bg-surface-2 border border-border font-display font-bold text-sm active:scale-95 transition"
              >
                Hand over unpaid
              </button>
              <button
                type="button"
                onClick={() => { setCollectGuard(null); handedTo.current = null; }}
                className="w-full h-10 rounded-xl text-xs font-display font-bold text-muted-foreground hover:text-foreground transition"
              >
                Cancel
              </button>
            </div>

            <p className="text-[10px] text-muted-foreground leading-snug">
              Handing it over unpaid keeps the ₦{collectGuard.balance.toLocaleString()} on their account and in Money Owed.
            </p>
          </div>
        </div>
      )}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        {/* The title, and nothing under it: the tabs beside it say the rest. */}
        <h1 className="font-display font-black text-xl">{view === 'record' ? 'Record Laundry' : view === 'runs' ? 'Runs' : 'Laundry Records'}</h1>

        <div className="flex flex-wrap gap-2">
          {/*
            No data-guide here any more.
            Two elements carried data-guide="record-job": this tab toggle and
            the button inside the intake that actually opens the sheet. The
            spotlight takes the first visible match and this one is higher in
            the DOM, so the last step of the setup walk pointed at a tab the
            merchant was already standing on. Tapping it changed nothing, which
            is exactly what "there is no place to click" describes.
          */}
          <button onClick={() => changeView('record')} className={`px-3 py-2 rounded-xl border text-xs font-display font-bold flex items-center gap-1.5 ${view === 'record' ? 'bg-primary text-primary-foreground border-primary' : 'bg-card border-border text-muted-foreground'}`}>
            <Plus className="w-3.5 h-3.5" /> Record Laundry
          </button>
          <button onClick={() => changeView('records')} className={`px-3 py-2 rounded-xl border text-xs font-display font-bold flex items-center gap-1.5 ${view === 'records' ? 'bg-primary text-primary-foreground border-primary' : 'bg-card border-border text-muted-foreground'}`}>
            <ClipboardList className="w-3.5 h-3.5" /> Records
          </button>
          {runCount > 0 && (
            <button onClick={() => changeView('runs')} className={`px-3 py-2 rounded-xl border text-xs font-display font-bold flex items-center gap-1.5 ${view === 'runs' ? 'bg-primary text-primary-foreground border-primary' : 'bg-card border-border text-muted-foreground'}`}>
              <Bike className="w-3.5 h-3.5" /> Runs · {runCount}
            </button>
          )}
          <button type="button" onClick={() => setIssueScope('')} className="rounded-xl border border-border bg-card px-3 py-2 text-xs font-bold">
            Issues{openIssueCount.size > 0 ? ' · ' + issueCache.issues.filter(issue => !issue.resolvedAt).length : ''}
          </button>
        </div>
      </div>

      {view === 'record' ? (
        // No explainer card here: the tag rule is stated on the receipt at the
        // moment it matters, and this screen exists to record a bundle, not to
        // describe one.
        <>
          <LaundryWalkInIntake
            store={store}
            onUpdate={onUpdate}
            currentUser={currentUser}
            onRecorded={setJustRecorded}
            onOpenPriceList={onOpenPriceList}
            /* The setup walk's last step is a rehearsal: it teaches the screen
               without leaving an invented customer in the books. */
            /*
             * Only while the guide is on screen saying so.
             *
             * This read `nextStep(...)?.id === 'first-job'` - the shop's data,
             * not the screen. A merchant whose guide never displayed opened
             * Intake, counted a real bundle into it, and was told afterwards
             * that it was practice and nothing had been saved. He took the
             * whole bundle in again.
             *
             * If the guide is not up, this is real work and it is saved.
             */
            practice={guideStep === 'first-job'}
            orders={orders}
            onOpenBundle={tagCode => {
              setView('records');
              setFilter('all');
              setRecordedBy(null);
              setSearch(tagCode);
            }}
          />

          {/*
            Recording a bundle used to leave no trace on this screen. The
            receipt closed, the form emptied, and the only proof it had worked
            was on another tab. These are the day's bundles, newest first, so
            the answer to "did that save?" is already on the screen you land
            back on.
          */}
          {recordedToday.length > 0 && (
            <div className="mt-4 space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-[11px] uppercase font-black text-muted-foreground">
                  Taken in today · {recordedToday.length}
                </p>
                <button
                  onClick={() => changeView('records')}
                  className="text-[11px] font-display font-black text-primary active:scale-95 transition"
                >
                  See all
                </button>
              </div>
              {recordedToday.slice(0, 4).map(record => (
                <button
                  key={record.order.id}
                  onClick={() => { setJustRecorded(record.clientRef); changeView('records'); }}
                  className={`w-full text-left rounded-xl border bg-card px-3 py-2.5 flex items-center gap-3 active:scale-[0.99] transition ${
                    justRecorded === record.clientRef ? 'border-primary' : 'border-border'
                  }`}
                >
                  <span className="font-mono font-black text-sm tracking-[0.1em] text-primary shrink-0">{record.tagCode}</span>
                  {Number(record.order?.service_metadata?.emergency_fee) > 0 && <span className="shrink-0 rounded-md bg-red-600 px-1.5 py-0.5 text-[10px] font-black text-white">🚨 EMERGENCY</span>}
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-display font-bold truncate">{record.customerName}</span>
                    <span className="block text-[10px] text-muted-foreground truncate">
                      {record.pieceCount ? `${record.pieceCount} ${record.pieceCount === 1 ? 'piece' : 'pieces'}` : record.serviceName}
                      {record.shelfLocation ? ` · ${record.shelfLocation}` : ''}
                    </span>
                  </span>
                  {record.balance > 0 && (
                    <span className="text-[10px] font-black text-amber-500 shrink-0">
                      ₦{record.balance.toLocaleString()}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </>
      ) : view === 'runs' ? (
        <LaundryRuns store={store} currentUser={currentUser} />
      ) : (
        <div className="space-y-3">
          <div className="flex gap-2">
          <div className="relative h-11 flex-1 min-w-0 rounded-xl bg-surface-2 border border-border flex items-center px-3.5">
            <Search className="w-4 h-4 text-muted-foreground shrink-0" />
            <input
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="Search tag, customer, phone, service or clothes..."
              className="w-full bg-transparent border-0 outline-none px-2 text-sm text-foreground placeholder:text-muted-foreground"
            />
            {search && (
              <button onClick={() => setSearch('')} className="p-1 rounded-lg hover:bg-card shrink-0" aria-label="Clear search">
                <X className="w-3.5 h-3.5 text-muted-foreground" />
              </button>
            )}
          </div>
          <RecordedByFilter records={decorated} selected={recordedBy} onSelect={setRecordedBy} />
          <button
            onClick={() => {
              const next = sortMode === 'urgent' ? 'newest' : 'urgent';
              setSortMode(next);
              try { localStorage.setItem(SORT_KEY, next); } catch { /* a preference is not worth an error */ }
            }}
            className="h-11 px-2.5 rounded-xl bg-surface-2 border border-border flex items-center gap-1 shrink-0 active:scale-95 transition"
            title={sortMode === 'urgent' ? 'Sorted by what needs attention. Tap for newest first.' : 'Sorted newest first. Tap for what needs attention.'}
            aria-label={sortMode === 'urgent' ? 'Sorted by urgency' : 'Sorted newest first'}
          >
            {sortMode === 'urgent'
              ? <AlertTriangle className="w-3.5 h-3.5 text-primary shrink-0" />
              : <Clock className="w-3.5 h-3.5 text-primary shrink-0" />}
            <span className="text-[10px] font-display font-black text-muted-foreground">
              {sortMode === 'urgent' ? 'Urgent' : 'New'}
            </span>
          </button>
          </div>

          {/* One row, equal columns. Five separate pills wrapped onto a second
              line and read as clutter; a segmented control always fits. */}
          <div className="grid grid-cols-5 gap-1 rounded-xl border border-border bg-surface-2 p-1">
            {FILTERS.map(option => {
              const count = counts[option.id];
              const active = filter === option.id;
              const isOverdue = option.id === 'overdue' && count > 0;
              return (
                <button
                  key={option.id}
                  onClick={() => setFilter(option.id)}
                  className={`rounded-lg py-1.5 px-0.5 text-center transition-colors ${
                    active
                      ? 'bg-primary text-primary-foreground'
                      : isOverdue
                        ? 'text-destructive'
                        : 'text-muted-foreground'
                  }`}
                >
                  <span className="block text-[10px] font-display font-bold leading-none truncate">{option.label}</span>
                  <span className="block mt-1 text-sm font-display font-black tabular-nums leading-none">{count}</span>
                </button>
              );
            })}
          </div>

          {visibleRecords.length === 0 ? (
            <div className="rounded-2xl border border-border bg-card p-8 text-center">
              <div className="w-12 h-12 rounded-2xl bg-primary/10 flex items-center justify-center mx-auto"><ClipboardList className="w-5 h-5 text-primary" /></div>
              <p className="font-display font-black mt-3">
                {debouncedSearch ? 'No matching laundry record' : filter === 'all' ? 'No laundry recorded yet' : `Nothing ${FILTERS.find(f => f.id === filter)?.label.toLowerCase()}`}
              </p>
              <p className="text-xs text-muted-foreground mt-1">
                {debouncedSearch
                  ? 'Try another tag or customer detail.'
                  : filter === 'all'
                    ? 'Use Record Laundry when a customer brings clothes to the shop.'
                    : 'Switch to All to see every laundry bundle.'}
              </p>
              {!debouncedSearch && filter === 'all' && <button onClick={() => changeView('record')} className="mt-4 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-display font-black">Record First Laundry</button>}
              {(debouncedSearch || filter !== 'all') && (
                <button onClick={() => { setSearch(''); setFilter('all'); }} className="mt-4 px-4 py-2.5 rounded-xl border border-border bg-surface-2 text-xs font-display font-black">Clear filters</button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {visibleRecords.map(record => {
                const next = nextLaundryStage(record.stage, washesClothes(record));
                const busy = stageBusy !== null;
                const packing = packingChoices[record.key] || defaultPacking;
                const packingItem = trackedSupplies.find(item => item.id === packing?.supplyId);
                const showPacking = trackedSupplies.length > 0 && !LAUNDRY_SETTLED_STAGES.includes(record.stage)
                  && !readLaundryPacking(record.order.service_metadata?.packing);
                const packingLabel = showPacking && packing?.quantity ? 'Pack & mark ready' : undefined;
                const work = worker && record.stage !== 'collected' && !['cancelled', 'canceled', 'rejected'].includes(String(record.order?.status || '').toLowerCase()) ? workRecordFromOrder(record.order) : null;
                const ironingOrder = work ? { ...orderToLaundryRecord(record.order, store.accessCode), garments: work.garments, clientRef: record.clientRef, workflowStage: record.stage } : null;
                const canConfirmIroning = ironingOrder && ironingRemaining(store, ironingOrder).length > 0;

                return (
                  <div
                    key={record.order.id}
                    data-client-ref={record.clientRef}
                    data-focus={`job:${record.clientRef}`}
                    className={`rounded-2xl border bg-card p-4 text-left transition-colors duration-500 ${
                      justRecorded && record.clientRef === justRecorded
                        ? 'border-primary ring-2 ring-primary/40'
                        : record.overdue ? 'border-destructive/40' : 'border-border'
                    }`}
                  >
                    {/* One frame for every bundle. Each part has its own place
                        and its own height, so a long list of clothes or a long
                        due time no longer pushes the rest of the card about. */}
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-black text-xl tracking-[0.12em] text-primary">{record.tagCode}</span>
                      {Number(record.order?.service_metadata?.emergency_fee) > 0 && <span className="shrink-0 rounded-md bg-red-600 px-1.5 py-0.5 text-[10px] font-black text-white">🚨 EMERGENCY</span>}
                      {/* The code, copied to paste into a chat or a search. */}
                      <button
                        type="button"
                        onClick={() => copyTag(record.tagCode)}
                        aria-label={`Copy ${record.tagCode}`}
                        className="w-7 h-7 rounded-lg bg-surface-2 border border-border flex items-center justify-center text-primary"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      {/* Synced or not, always in the corner: it only needs a
                          look when it is orange. Tapped, it says what it means
                          in a small note, closed by a tap anywhere else. */}
                      <div className="ml-auto relative shrink-0">
                        <button
                          type="button"
                          onClick={() => setSyncNote(current => (current === record.key ? null : record.key))}
                          aria-label={record.synced ? 'Synced' : 'Not synced'}
                          aria-expanded={syncNote === record.key}
                          className={`w-7 h-7 rounded-full inline-flex items-center justify-center ${record.synced ? 'bg-emerald-500/15 text-emerald-500' : 'bg-amber-500/20 text-amber-500'} ${syncNote === record.key ? 'ring-2 ring-offset-2 ring-offset-card ' + (record.synced ? 'ring-emerald-500' : 'ring-amber-500') : ''}`}
                        >
                          {record.synced ? <Cloud className="w-3.5 h-3.5" /> : <CloudOff className="w-3.5 h-3.5" />}
                        </button>
                        {syncNote === record.key && (
                          <>
                            <div className="fixed inset-0 z-[60]" aria-hidden="true" onClick={() => setSyncNote(null)} />
                            <div role="note" data-sync-note className="absolute right-0 top-full mt-2.5 z-[61] w-64 rounded-2xl border border-border bg-surface-2 p-3 text-left shadow-lg">
                              <span aria-hidden="true" className="absolute -top-1.5 right-2.5 w-3 h-3 rotate-45 bg-surface-2 border-l border-t border-border" />
                              {record.order._pickupSyncError ? (
                                <>
                                  <p className="text-xs font-bold text-amber-500">Pickup needs review</p>
                                  <p className="mt-1 text-[11px] text-muted-foreground">{record.order._pickupSyncError}</p>
                                </>
                              ) : record.synced ? (
                                <>
                                  <p className="text-xs font-display font-black text-emerald-500 flex items-center gap-1.5"><Cloud className="w-3.5 h-3.5" /> Saved online</p>
                                  <p className="text-[11px] text-muted-foreground mt-1">This order is backed up and shows on every phone in your shop.</p>
                                </>
                              ) : (
                                <>
                                  <p className="text-xs font-display font-black text-amber-500 flex items-center gap-1.5"><CloudOff className="w-3.5 h-3.5" /> On this phone only</p>
                                  <p className="text-[11px] text-muted-foreground mt-1">It goes online by itself when there is internet. Don't clear the app until the cloud turns green.</p>
                                </>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    {/* The stage, when it is due, and any extras: one line. */}
                    <div className="mt-2 flex items-center gap-1.5 overflow-hidden whitespace-nowrap">
                      <span className="shrink-0 px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[10px] font-black capitalize">{record.statusLabel}</span>
                      {/* Was "Overdue", identical on every late bundle, or
                          the full toLocaleString of the promised time.
                          Neither told an attendant which bundle to pick up
                          first on a busy morning. */}
                      {record.due && (
                        <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-black ${
                          record.due.tone === 'late'
                            ? 'bg-destructive/10 text-destructive'
                            : record.due.tone === 'soon'
                              ? 'bg-amber-500/10 text-amber-500'
                              : 'bg-surface-3 text-muted-foreground'
                        }`}>
                          {record.due.text}
                        </span>
                      )}
                      {record.modifiers.map(modifier => (
                        <span key={modifier} className="shrink-0 px-2 py-0.5 rounded-full bg-primary/10 text-primary text-[10px] font-black">
                          {modifier}
                        </span>
                      ))}
                    </div>

                    {/* The customer is what the attendant looks for, so the
                        name is the biggest thing on the card: one line, with
                        the phone under it. */}
                    <p className="mt-2.5 font-display font-black text-2xl leading-tight truncate">{record.customerName}</p>
                    <p className="text-xs text-muted-foreground mt-0.5 truncate">{record.customerPhone || 'No phone number'}</p>

                    {/* The money, always in the same three boxes. */}
                    <div className="mt-3 grid grid-cols-3 rounded-xl bg-surface-2 border border-border divide-x divide-border" data-money>
                      <div className="px-3 py-2 min-w-0">
                        <p className="text-[10px] text-muted-foreground font-bold">Total</p>
                        <p className="font-display font-black text-base truncate">₦{record.total.toLocaleString()}</p>
                      </div>
                      <div className="px-3 py-2 min-w-0" data-paid-so-far>
                        <p className="text-[10px] text-muted-foreground font-bold">Paid</p>
                        <p className={`font-display font-black text-base truncate ${record.total > record.balance ? 'text-emerald-500' : ''}`}>₦{(record.total - record.balance).toLocaleString()}</p>
                      </div>
                      <div className="px-3 py-2 min-w-0">
                        <p className="text-[10px] text-muted-foreground font-bold">{record.stage === 'collected' && record.balance > 0 ? 'Owed' : 'To pay'}</p>
                        {record.balance > 0
                          ? <p className="font-display font-black text-base truncate text-amber-500">₦{record.balance.toLocaleString()}</p>
                          : <p className="font-display font-black text-base truncate text-emerald-500">Paid</p>}
                      </div>
                    </div>

                    {/* The clothes, in two lines that never grow: the service,
                        then the clothes, ending in "+3 more" when they do not
                        fit. Tapping that shows the whole list. */}
                    {(() => {
                      const clothes = record.garmentSummary ? record.garmentSummary.split(', ').filter(Boolean) : [];
                      const open = openClothes === record.key;
                      const shown = open ? clothes : clothes.slice(0, 3);
                      const hidden = clothes.length - shown.length;
                      const howDone = [record.washMethod, record.dryMethod].filter(Boolean).join(' · ');
                      return (
                        <div className="mt-3 space-y-2">
                          <div className="min-w-0 text-xs">
                            <p className="truncate text-muted-foreground" data-processing>
                              <span className="font-bold text-foreground">{record.serviceName}</span>
                              {record.pieceCount ? ` · ${record.pieceCount} ${record.pieceCount === 1 ? 'piece' : 'pieces'}` : ''}
                              {howDone ? ` · ${howDone}` : ''}
                            </p>
                            {clothes.length > 0 && (
                              <p className={`text-muted-foreground mt-0.5 ${open ? '' : 'truncate'}`}>
                                {shown.join(', ')}
                                {hidden > 0 && (
                                  <button type="button" onClick={() => setOpenClothes(record.key)} className="ml-1 font-display font-bold text-primary">
                                    +{hidden} more
                                  </button>
                                )}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    {record.clientRef && (
                      <div className="mt-3 space-y-2">
                        <BundlePhotos clientRef={record.clientRef} accessCode={store.accessCode} hint={false} />
                        <div className="flex flex-wrap gap-2">
                          <button type="button" className="min-h-10 rounded-xl border border-border px-3 text-xs font-bold" onClick={() => setReportIssue({
                            clientRef: record.clientRef,
                            orderCode: record.tagCode,
                            customerName: record.customerName,
                            garments: record.pickupPieces.map(piece => piece.garment),
                            noticedAt: record.stage === 'received' ? 'Drop-off' : record.stage === 'collected' ? 'After handover' : 'During work',
                          })}>Report issue</button>
                          {Boolean(openIssueCount.get(record.clientRef)) && <button type="button" className="min-h-10 rounded-xl bg-primary/10 px-3 text-xs font-bold text-primary"
                            onClick={() => setIssueScope(record.clientRef)}>{openIssueCount.get(record.clientRef)} open {openIssueCount.get(record.clientRef) === 1 ? 'issue' : 'issues'}</button>}
                        </div>
                      </div>
                    )}
                    {record.pickups.length > 0 && (
                      <div className="mt-3 space-y-1 rounded-xl border border-border bg-surface-2 p-3 text-xs">
                        <p><b>Handed back</b> · {record.pickupPieces.filter(piece => record.stage === 'collected' || piece.collected > 0)
                          .map(piece => [record.stage === 'collected' ? piece.total : piece.collected, piece.garment].join(' ')).join(' · ')}</p>
                        {record.stage !== 'collected' && <p><b>Ready for pickup</b> · {record.pickupPieces.filter(piece => piece.remaining > 0)
                          .map(piece => [piece.remaining, piece.garment].join(' ')).join(' · ')}</p>}
                      </div>
                    )}
                    {/* Who did what, as a small table with its labels on the
                        left. "Taken in by" is said once; only the newest step
                        shows here, and the whole list is in More. */}
                    {(() => {
                      const timeline = bundleTimeline(record);
                      const takenBy = recordedByLabel(record);
                      const taken = timeline.find(step => step.label === 'Taken in');
                      const latest = [...timeline].reverse().find(step => step.label !== 'Taken in');
                      return (
                        <dl className="mt-3 pt-2.5 border-t border-border grid grid-cols-[76px_minmax(0,1fr)] gap-y-1.5 text-xs">
                          <dt className="text-muted-foreground">Taken in</dt>
                          <dd className="truncate">
                            <b className="font-semibold">{takenBy || taken?.by || 'Name not recorded'}</b>
                            <span className="text-muted-foreground">{record.recordedByRole ? ` · ${record.recordedByRole}` : ''}{taken ? ` · ${shortWhen(taken.at)}` : ''}</span>
                          </dd>
                          <dt className="text-muted-foreground">Last step</dt>
                          <dd className="truncate text-muted-foreground">
                            {latest
                              ? <><b className="font-semibold text-foreground">{latest.label}</b>{latest.by ? ` · ${latest.by}` : ''} · {shortWhen(latest.at)}</>
                              : 'Nothing yet'}
                          </dd>
                          {record.shelfLocation && (
                            <>
                              <dt className="text-muted-foreground">Shelf</dt>
                              <dd className="truncate inline-flex items-center gap-1"><MapPin className="w-3 h-3 text-sky-500" /> {record.shelfLocation}</dd>
                            </>
                          )}
                          {record.address && (
                            <>
                              <dt className="text-muted-foreground">Address</dt>
                              <dd className="truncate">{record.address}</dd>
                            </>
                          )}
                          {/* Who else may collect, and who actually did. */}
                          <dt className="text-muted-foreground">Collector</dt>
                          <dd className="truncate">
                            {record.stage === 'collected' ? (
                              record.collectedBy ? <>Collected by <b className="font-semibold">{record.collectedBy}</b></> : <span className="text-muted-foreground">Collected</span>
                            ) : (record.collectors || []).length > 0 ? (
                              <>
                                {(record.collectors || []).map(person => person.name).join(', ')}
                                {' · '}
                                <button
                                  type="button"
                                  onClick={() => setCollectorEdit({ record, list: (record.collectors || []).map(person => ({ name: person.name, phone: person.phone || '' })) })}
                                  className="font-display font-bold text-primary"
                                >
                                  change
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setCollectorEdit({ record, list: [{ name: '', phone: '' }] })}
                                aria-label="+ Someone else may collect"
                                className="font-display font-bold text-primary"
                              >
                                + Add
                              </button>
                            )}
                          </dd>
                        </dl>
                      );
                    })()}

                    {showPacking && (
                      <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-2 p-3 text-sm">
                        <div><b>Packing</b><p className="text-muted-foreground">{packingItem ? [packing?.quantity, packingItem.name].join(' × ') : 'No supplies used'}</p></div>
                        <button type="button" aria-label="Change packing" onClick={() => setPackingEdit({
                          key: record.key, supplyId: packing?.supplyId || '', quantity: String(packing?.quantity || 1),
                        })} className="min-h-10 px-2 font-bold text-primary">Change</button>
                      </div>
                    )}
                    {/* The buttons, two to a row and all the same width. */}
                    <div className="mt-3 grid grid-cols-2 gap-2">
                      {canConfirmIroning && (
                        <button type="button" onClick={() => setIroningBundle(ironingOrder)} disabled={busy} className="h-10 rounded-xl border border-primary/40 bg-primary/10 px-3 text-xs font-bold text-primary disabled:opacity-50">
                          Finished ironing
                        </button>
                      )}
                      {next && (
                        <button
                          onClick={() => changeStage(record, next.id)}
                          disabled={busy || (next.id === 'collected' && Boolean(record.order._pickupSyncError))}
                          className={`h-10 px-3 rounded-xl text-xs font-display font-black disabled:opacity-40 ${next.id !== 'collected' ? 'bg-blue-600 text-white'
                            : record.balance > 0 ? 'border border-border bg-surface-2 text-muted-foreground' : 'col-span-2 h-14 text-base bg-primary text-primary-foreground'}`}
                        >
                          {stageBusy === record.key ? 'Saving…' : next.id === 'collected'
                            ? (record.balance > 0 ? 'Hand over unpaid…' : record.pickups.length ? 'Hand over remaining' : 'Hand over all')
                            : next.id === 'ready' && packingLabel ? packingLabel : stageButtonLabel(record.stage, next.id)}
                        </button>
                      )}

                      {record.stage === 'ready' && record.clientRef && !record.order._pickupSyncError && record.pickupPieces.reduce((sum, piece) => sum + piece.remaining, 0) > 1 && (
                        <button type="button" disabled={busy} onClick={() => setPickupAsk(record.key)}
                          className="h-10 rounded-xl border border-primary/40 bg-primary/10 px-2 text-xs font-bold text-primary disabled:opacity-40">
                          Hand over some
                        </button>
                      )}
                      {/* Straight to Ready.
                          The chain is Received, Washing, Drying, Ironing,
                          Folding, Ready — five taps to get a bundle to the
                          point a customer can collect it. A shop that only
                          washes and irons still had to walk through Drying and
                          Folding, or find the stage dropdown and work out that
                          it jumps. This is the stage that changes what anyone
                          can do next, so it gets its own button. */}
                      {/* One tap at the counter: the customer is here and the work was done
                          but never marked. Ready is filled in first (with its packing, so
                          cost per piece still counts), then the usual hand-over and payment. */}
                      {!LAUNDRY_SETTLED_STAGES.includes(record.stage) && record.clientRef && !record.pickups.length && !(Date.now() - (justHanded[record.key] || 0) < 30_000) && (
                        <button
                          onClick={() => handOverNow(record)}
                          disabled={busy || Boolean(record.order._pickupSyncError)}
                          className="h-10 px-3 rounded-xl bg-emerald-600 text-white text-xs font-display font-black disabled:opacity-40"
                        >
                          Hand over now
                        </button>
                      )}
                      {!LAUNDRY_SETTLED_STAGES.includes(record.stage) && next?.id !== 'ready' && (
                        <button
                          onClick={() => changeStage(record, 'ready')}
                          disabled={busy}
                          className="h-10 px-3 rounded-xl border border-primary/40 bg-primary/10 text-primary text-xs font-display font-black disabled:opacity-40"
                        >
                          {packingLabel || 'Ready'}
                        </button>
                      )}

                      {/* Money first: one big button while anything is owed. How they paid is asked next. */}
                      {record.balance > 0 && (
                        <button onClick={() => setPayAsk(record)} disabled={busy}
                          className="order-first col-span-2 h-14 rounded-xl bg-amber-500 text-black text-base font-display font-black disabled:opacity-40 flex items-center justify-center gap-2">
                          <Banknote className="w-5 h-5" /> Take ₦{record.balance.toLocaleString()}
                        </button>
                      )}

                      {canUndoPayment && (() => {
                        const last = lastLaundryPayment(store, record.clientRef);
                        const sale = last && store.sales.find(item => item.pendingPaymentId === 'laundry-' + record.clientRef && item.date === last.at);
                        if (!sale || !last) return null;
                        return (
                          // How it was paid, in big words, so a wrong tap is seen at once and undone right here.
                          <div className="order-first col-span-2 flex items-center gap-2 rounded-xl border border-emerald-600/50 bg-emerald-600/10 p-2.5">
                            <div className="min-w-0 flex-1">
                              <p className="font-display font-black text-sm">Paid ₦{last.amount.toLocaleString()} in {last.method === 'cash' || last.method === 'transfer' ? methodLabel(last.method).toUpperCase() : last.method === 'mixed' ? 'CASH + TRANSFER' : 'a way not recorded'}</p>
                              {last.takenBy && <p className="truncate text-xs text-muted-foreground">Taken by {last.takenBy} · {shortWhen(Date.parse(last.at))}</p>}
                            </div>
                            <button type="button" data-undo-payment disabled={busy} aria-label={`Undo ₦${last.amount.toLocaleString()} paid`}
                              onClick={() => setUndoAsk({ sales: [sale], code: record.tagCode })}
                              className="flex h-11 shrink-0 items-center gap-1 rounded-xl border border-border bg-card px-3 text-xs font-bold disabled:opacity-40">
                              <Undo2 className="w-4 h-4" /> Undo
                            </button>
                          </div>
                        );
                      })()}
                    </div>

                    {/* Sending and fixing, in one short row. WhatsApp sits at
                        the right end, under a right thumb. Change holds service
                        and customer; More holds the stages and the history. */}
                    <div className="mt-2 flex items-center gap-2">
                      {/*
                        The ticket again, on demand.

                        This is the one thing paper cannot do. A customer who
                        has lost their half of a paper ticket has lost it, and
                        the argument that follows is why shops keep a second
                        book. Here the shop turns the phone round and the
                        ticket is back, with the same code and the same
                        balance on it.
                      */}
                      <button
                        onClick={() => setTicket(record)}
                        className="h-10 flex-1 px-2 rounded-xl bg-surface-2 border border-border text-xs font-display font-black flex items-center justify-center gap-1.5"
                      >
                        <Ticket className="w-4 h-4" /> Ticket
                      </button>

                      {(record.stage !== 'collected' || !store.staffDevice) && (
                        <button
                          onClick={() => setCardMenu({ record, kind: 'change' })}
                          className="h-10 flex-1 px-2 rounded-xl bg-surface-2 border border-border text-xs font-display font-black flex items-center justify-center gap-1.5"
                        >
                          <Pencil className="w-4 h-4" /> Change
                        </button>
                      )}

                      <button
                        onClick={() => setCardMenu({ record, kind: 'more' })}
                        className="h-10 flex-1 px-2 rounded-xl bg-surface-2 border border-border text-xs font-display font-black flex items-center justify-center gap-1.5"
                      >
                        <Ellipsis className="w-4 h-4" /> More
                      </button>

                      {record.whatsapp && (() => {
                        const kind = record.whatsapp.kind === 'ready' ? 'Ready' : record.whatsapp.kind === 'reminder' ? 'Reminder' : record.whatsapp.kind === 'processing' ? 'Update' : record.whatsapp.kind === 'completed' ? 'Thank You' : 'Receipt';
                        return (
                          <button
                            onClick={() => sendWhatsApp(record.order)}
                            aria-label={`WhatsApp ${kind}`}
                            title={`WhatsApp ${kind}`}
                            className="h-10 w-12 shrink-0 flex items-center justify-center text-[#25D366]"
                          >
                            <WhatsAppIcon className="w-8 h-8" />
                          </button>
                        );
                      })()}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="rounded-2xl border border-border bg-card">
            <button
              onClick={() => setShowEquipment(current => !current)}
              className="w-full flex items-center justify-between gap-3 p-4 text-left"
            >
              <span className="font-display font-black text-sm">Machines & methods</span>
              {showEquipment ? <ChevronUp className="w-4 h-4 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
            </button>
            {showEquipment && (
              <div className="px-4 pb-4">
                {/* Every record, not visibleRecords. Machine usage was counted from
                    whatever the search box and filter tabs happened to be showing,
                    so filtering to Ready made most machines look idle. */}
                <LaundryEquipmentPanel store={store} orders={decorated.map(record => record.order)} onUpdate={onUpdate} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
