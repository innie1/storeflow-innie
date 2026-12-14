import { useCallback, useRef, useState } from 'react';
import { resolveBusinessType, runsATill } from '@/lib/business-runtime';
import { StoreData, StaffMember, Shift, PieceRate } from '@/types/store';
import {
  addStaffMember, updateStaffMember, startShift, endShift, saveStore
} from '@/lib/store-data';
import {
  Briefcase, UserPlus, Lock, Key, Shield, Calendar, Play, Square, FileText, CheckSquare, DoorOpen, ChevronDown, Edit, Check, X, Share2, Cloud, MoreHorizontal, Receipt
} from 'lucide-react';
import { showToast } from '@/components/Toast';
import { ANY_GARMENT, hasMonthlySalary, isPerPieceWorker, pendingClaims, setPieceRate, taskLabel, WORK_TASKS } from '@/lib/piece-work';
import { isSalaried, payDayInWords } from '@/lib/payday';
import WorkerReportSheet from '@/components/staff/WorkerReportSheet';
import { getLaundryPricingConfig } from '@/lib/laundry-pricing';
import RecordWork from '@/components/laundry/RecordWork';
import WorkerEarnings from '@/components/laundry/WorkerEarnings';
import ContactPickButton from '@/components/ContactPickButton';
import WorkerLeavingSheet from '@/components/staff/WorkerLeavingSheet';
import { bringBackWorker } from '@/lib/worker-leaving';
import ScrollLock from '@/components/ScrollLock';
import { canSeeMoney } from '@/lib/permissions';
import StaffExpenseSettings from '@/components/staff/StaffExpenseSettings';
import DeviceRequests, { type CloudState } from '@/components/staff/DeviceRequests';
import CloudAuthModal from '@/components/CloudAuthModal';
import { getPendingStoreSync, retryStoreSync } from '@/lib/store-cloud-sync';
import { inviteLink, inviteMessage, roleWithArticle } from '@/lib/staff-join';
import { staffPinHash } from '@/lib/staff-pin';

interface StaffManagementProps {
  store: StoreData;
  onUpdate: (s: StoreData) => void;
  currentUser?: any;
  /** The shop's bundles from the cloud, for Record work. */
  orders?: any[];
}

/**
 * What a named role can open, in the merchant's words.
 *
 * The four tick-boxes below the role are only ever read for a custom role —
 * every named role's access is fixed in isTabAllowed and ignores them
 * entirely. So ticking "Reports" for an attendant did nothing at all, which is
 * a worse lie than not offering it. Named roles now show what they get instead
 * of pretending to be configurable.
 */
function roleOpens(role: string, hasTill: boolean): string[] {
  switch (role) {
    case 'cashier':
      return ['Sell and take payment', 'The cash drawer and their shift', 'Sales history, without the totals'];
    case 'attendant':
      return [
        hasTill ? 'Take orders in and hand them back' : 'Record work coming in and hand it back',
        'Move a job along to ready and collected',
        'Look up a customer',
      ];
    case 'inventory':
      return ['Stock and stock counts', 'Suppliers and restocking', 'The marketplace and wishlist'];
    case 'supervisor':
      return ['See all the work on the floor', 'The team list, without changing it', 'Customers, and what is owed at hand-over'];
    case 'accountant':
      return ['Expenses and pending payments', 'Reports, ROI and the ledger', 'No changes to stock or prices'];
    case 'manager':
      return ['Everything except store settings', 'Can delete records and see all takings', "Approves workers' expenses and piece work", 'Cannot change staff accounts or pay workers'];
    default:
      return ['The dashboard and messages'];
  }
}

export default function StaffManagement({ store, onUpdate, currentUser, orders }: StaffManagementProps) {
  /**
   * A laundry has no till.
   *
   * This screen opened with a Shift Controller, an "Opening drawer cash" box
   * and an "Open Cashier Shift" button, above the thing the owner came for. A
   * laundry, a barber, a tailor — none of them cash up a drawer, and being
   * shown a provision shop's till before you can add a worker is what makes
   * the app feel like it is for somebody else's business.
   */
  const hasTill = runsATill(store);
  const laundryOwner = currentUser?.role === 'owner' && resolveBusinessType(store) === 'laundry';
  /** Whether whoever has this page open is trusted with the money. */
  const seesMoney = canSeeMoney(currentUser);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingStaff, setEditingStaff] = useState<StaffMember | null>(null);
  /** Who is leaving: the box with their last day and last pay. */
  const [leavingFor, setLeavingFor] = useState<StaffMember | null>(null);
  /** Somebody from Past workers being brought back: saved from the edit form. */
  const [bringingBack, setBringingBack] = useState(false);
  const [showPast, setShowPast] = useState(false);
  const [actionsFor, setActionsFor] = useState<string | null>(null);

  /*
   * Inviting workers needs the shop online: a worker's phone finds it by
   * asking the cloud. When it is not, inviting puts it online right here -
   * sign in or make the account, then upload - instead of sending the owner
   * off to Settings and back.
   */
  const [cloudState, setCloudState] = useState<CloudState>('loading');
  const [justAdded, setJustAdded] = useState<StaffMember | null>(null);
  const [goingOnline, setGoingOnline] = useState(false);
  const [cloudCheck, setCloudCheck] = useState(0);
  const latestStore = useRef(store);
  latestStore.current = store;
  const onlineStarted = useRef(false);

  const goOnline = useCallback(() => { onlineStarted.current = false; setGoingOnline(true); }, []);

  // Stable, because the sign-in sheet calls it at once when already signed in.
  const putShopOnline = useCallback(async () => {
    if (onlineStarted.current) return;
    onlineStarted.current = true;
    setGoingOnline(false);
    const current = latestStore.current;
    const next = { ...current, managerSettings: { ...current.managerSettings, multiDeviceSync: true } } as StoreData;
    saveStore(next);
    onUpdate(next);
    await retryStoreSync(next.accessCode);
    setCloudCheck(n => n + 1);
    const held = getPendingStoreSync(next.accessCode);
    if (held && (held.state === 'error' || held.state === 'conflict')) {
      showToast(`Signed in, but the shop could not be uploaded yet. ${held.error || 'Try again in a moment.'}`, 'error', 7000);
    } else {
      showToast('Your shop is online. Workers can now use your invite link.', 'success');
    }
  }, [onUpdate]);

  const inviteWorker = async (worker: StaffMember) => {
    if (cloudState === 'signin' || cloudState === 'notOnline') return goOnline();
    if (cloudState === 'offline') return showToast('No internet right now. Invites can be sent once you are online.', 'error');
    // 'public': customers already find the shop online, so the link works.
    if ((cloudState !== 'ready' && cloudState !== 'public') || !store.storeId) return showToast('Checking your shop is online. Try again in a moment.', 'info');
    const text = inviteMessage(store.storeName, inviteLink(store.storeId), worker.name, worker.role);
    try {
      if (navigator.share) await navigator.share({ text });
      else { await navigator.clipboard.writeText(text); showToast(`Invite for ${worker.name} copied. Paste it to them.`); }
    } catch { /* closed the share sheet */ }
  };

  // Form states for adding staff
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [phone, setPhone] = useState('');
  /** What they are paid a month. Feeds the shop's fixed costs. */
  const [salary, setSalary] = useState('');
  /** The day of the month the salary is paid. Empty means the last day. */
  const [payDay, setPayDay] = useState('');
  const [payType, setPayType] = useState<'monthly' | 'per_piece' | 'salary_piece' | 'none'>('monthly');
  const [pieceRates, setPieceRates] = useState<PieceRate[]>([]);
  const [newRateTask, setNewRateTask] = useState<string>(WORK_TASKS[0].id);
  const [newRateGarment, setNewRateGarment] = useState('');
  /** The rate typed once in quick setup, before tapping what it is for. */
  const [rateDraft, setRateDraft] = useState('');
  const [recordingFor, setRecordingFor] = useState<StaffMember | null>(null);
  const [earningsFor, setEarningsFor] = useState<StaffMember | null>(null);
  /** Whose work report is open: what they did over a stretch, to send on WhatsApp. */
  const [reportFor, setReportFor] = useState<StaffMember | null>(null);

  /** Claims this worker has waiting, so an owner can see there is something. */
  const pendingFor = (workerId: string) =>
    pendingClaims(store).filter(entry => entry.workerId === workerId).length;

  /** What is typed in a rate box right now, as a string. */
  const rateFor = (task: string, garmentType: string) => {
    const found = pieceRates.find(r => r.task === task && r.garmentType.toLowerCase() === garmentType.toLowerCase());
    return found ? String(found.rate) : '';
  };

  /*
   * Zero and empty both mean "no rate", which setPieceRate turns into a
   * removal rather than a rate of nothing - recording free work by accident is
   * exactly the kind of thing that only shows up on payday.
   */
  const changeRate = (task: string, garmentType: string, value: string) => {
    const rate = Number(value.replace(/[^0-9]/g, '')) || 0;
    setPieceRates(current => {
      const next = setPieceRate(current, { task, garmentType, rate });
      // Keep the row on screen at zero while its box is being retyped; saving
      // still drops anything left at zero.
      if (rate === 0 && !next.some(r => r.task === task && r.garmentType === garmentType)) {
        return [...next, { task, garmentType, rate: 0 }];
      }
      return next;
    });
  };

  /** The clothes this shop already prices, offered as taps in quick setup. */
  const clothingTypes = getLaundryPricingConfig(store).garmentTypes;

  const sameItem = (rate: PieceRate, task: string, garmentType: string) =>
    rate.task === task && rate.garmentType.toLowerCase() === garmentType.toLowerCase();

  /** Puts the typed rate on one item for the chosen task. False when no rate is typed. */
  const giveRate = (garmentType: string): boolean => {
    const rate = Number(rateDraft) || 0;
    if (rate <= 0) {
      showToast('Type the rate first, then tap what it is for', 'info');
      return false;
    }
    setPieceRates(list => setPieceRate(list, { task: newRateTask, garmentType, rate }));
    return true;
  };

  /**
   * A tap on an item: give it the typed rate, or take it off again if it
   * already has that rate. A wrong tap is undone by tapping again.
   */
  const toggleRate = (garmentType: string) => {
    const current = pieceRates.find(rate => sameItem(rate, newRateTask, garmentType) && rate.rate > 0);
    const typed = Number(rateDraft) || 0;
    if (current && (typed === 0 || typed === current.rate)) {
      setPieceRates(list => list.filter(rate => !sameItem(rate, newRateTask, garmentType)));
      return;
    }
    giveRate(garmentType);
  };
  // Whichever role the shop is most likely to be adding: a till shop hires a
  // cashier, a laundry or a barber hires someone to take work in.
  const [role, setRole] = useState<StaffMember['role']>(
    runsATill(store) ? 'cashier' : 'attendant',
  );
  
  // Permissions states
  const [salesAccess, setSalesAccess] = useState(true);
  const [inventoryAccess, setInventoryAccess] = useState(false);
  const [reportsAccess, setReportsAccess] = useState(false);
  const [settingsAccess, setSettingsAccess] = useState(false);
  /** A supervisor trusted with the money. Off until the owner turns it on. */
  const [moneyAccess, setMoneyAccess] = useState(false);

  // Shift tracking states
  const [activeStaffId, setActiveStaffId] = useState('');
  const [openingCash, setOpeningCash] = useState('');
  const [closingCash, setClosingCash] = useState('');
  const [activeShift, setActiveShift] = useState<Shift | null>(null);

  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !pin.trim()) {
      showToast('Name and security credentials are required', 'error');
      return;
    }

    if (pin.length !== 4 || /[^0-9]/.test(pin)) {
      showToast('Security PIN must be exactly a 4-digit numeric code', 'error');
      return;
    }

    const nextStore = addStaffMember(store, {
      name: name.trim(),
      pin: '',
      pinHash: await staffPinHash(store, pin),
      phone: phone.trim(),
      monthlySalary: hasMonthlySalary({ payType }) ? Math.max(0, Number(salary) || 0) : 0,
      payDay: hasMonthlySalary({ payType }) && Number(payDay) >= 1 && Number(payDay) <= 31 ? Number(payDay) : undefined,
      addedAt: new Date().toISOString(),
      payType,
      pieceRates: isPerPieceWorker({ payType }) ? pieceRates.filter(r => r.rate > 0) : [],
      role,
      permissions: {
        sales: salesAccess,
        inventory: inventoryAccess,
        reports: reportsAccess,
        settings: settingsAccess,
        // Only ever for a supervisor; every other role ignores it.
        money: role === 'supervisor' && moneyAccess
      }
    });
    onUpdate(nextStore);
    resetForm();
    // The moment the worker exists - name, PIN, role - is the moment to send
    // their invite, so it is offered here rather than left to be found.
    const known = new Set((store.staffMembers || []).map(member => member.id));
    const added = (nextStore.staffMembers || []).find(member => !known.has(member.id));
    if (added && currentUser?.role === 'owner') setJustAdded(added);
    else showToast('Employee account created!');
  };

  const handleEditStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    // A blank PIN keeps the old one; a worker coming back needs a new one.
    if (!editingStaff || !name.trim() || (bringingBack && !pin.trim())) return;

    if (pin && (pin.length !== 4 || /[^0-9]/.test(pin))) {
      showToast('Security PIN must be exactly a 4-digit numeric code', 'error');
      return;
    }

    const details = {
      name: name.trim(),
      ...(pin ? { pin: '', pinHash: await staffPinHash(store, pin) } : {}),
      phone: phone.trim(),
      monthlySalary: hasMonthlySalary({ payType }) ? Math.max(0, Number(salary) || 0) : 0,
      payDay: hasMonthlySalary({ payType }) && Number(payDay) >= 1 && Number(payDay) <= 31 ? Number(payDay) : undefined,
      payType,
      pieceRates: isPerPieceWorker({ payType }) ? pieceRates.filter(r => r.rate > 0) : [],
      role,
      permissions: {
        sales: salesAccess,
        inventory: inventoryAccess,
        reports: reportsAccess,
        settings: settingsAccess,
        // Only ever for a supervisor; every other role ignores it.
        money: role === 'supervisor' && moneyAccess
      }
    };
    if (bringingBack) {
      onUpdate(bringBackWorker(store, editingStaff.id, details));
      showToast(`${details.name} is back on the team`);
      resetForm();
      return;
    }
    const nextStore = updateStaffMember(store, editingStaff.id, details);
    onUpdate(nextStore);
    showToast('Employee settings updated!');
    resetForm();
  };


  const handleStartShift = () => {
    if (!activeStaffId) {
      showToast('Please select a staff member to start a shift', 'error');
      return;
    }
    const staff = (store.staffMembers || []).find(s => s.id === activeStaffId);
    if (!staff) return;
    
    const cash = Number(openingCash) || 0;
    const nextStore = startShift(store, staff.id, staff.name, cash);
    
    // Set active shift in local UI state
    const currentShift = nextStore.shifts?.[0] || null;
    setActiveShift(currentShift);
    
    onUpdate(nextStore);
    showToast(`✓ Shift started for ${staff.name}`);
    setOpeningCash('');
  };

  const handleEndShift = () => {
    if (!activeShift) return;
    const cash = Number(closingCash) || 0;
    const nextStore = endShift(store, activeShift.id, cash);
    
    // Clear active shift in local state
    setActiveShift(null);
    setClosingCash('');
    
    onUpdate(nextStore);
    showToast(`✓ Shift ended. Shift report saved!`);
  };

  const resetForm = () => {
    setName('');
    setPin('');
    setPhone('');
    setSalary('');
    setPayDay('');
    setPayType('monthly');
    setPieceRates([]);
    setNewRateGarment('');
    setNewRateTask(WORK_TASKS[0].id);
    setRateDraft('');
    setRole(runsATill(store) ? 'cashier' : 'attendant');
    setSalesAccess(true);
    setInventoryAccess(false);
    setReportsAccess(false);
    setSettingsAccess(false);
    setMoneyAccess(false);
    setShowAddModal(false);
    setEditingStaff(null);
    setBringingBack(false);
  };

  const startEdit = (s: StaffMember) => {
    setBringingBack(false);
    setEditingStaff(s);
    setName(s.name);
    setPin('');
    setPhone(s.phone || '');
    setSalary(s.monthlySalary ? String(s.monthlySalary) : '');
    setPayDay(s.payDay ? String(s.payDay) : '');
    setPayType(s.payType || 'monthly');
    setPieceRates(s.pieceRates || []);
    setRateDraft('');
    setRole(s.role);
    setSalesAccess(s.permissions.sales);
    setInventoryAccess(s.permissions.inventory);
    setReportsAccess(s.permissions.reports);
    setSettingsAccess(s.permissions.settings);
    setMoneyAccess(Boolean(s.permissions.money));
    setShowAddModal(true);
  };

  const staffMembers = store.staffMembers || [];
  const pastStaff = store.pastStaff || [];
  const shifts = store.shifts || [];

  return (
    <>
      {/* Full-screen, because both are a job of work rather than a glance. */}
      {recordingFor && (
        <RecordWork
          store={store}
          worker={recordingFor}
          showMoney={seesMoney}
          orders={orders}
          onUpdate={onUpdate}
          onClose={() => setRecordingFor(null)}
        />
      )}
      {reportFor && (
        <WorkerReportSheet
          store={store}
          person={{ id: reportFor.id, name: reportFor.name, role: reportFor.role }}
          sendTo={{ phone: reportFor.phone, label: reportFor.phone ? `Send to ${reportFor.name}` : 'Send on WhatsApp' }}
          onClose={() => setReportFor(null)}
          ordersByDay={laundryOwner}
        />
      )}
      {earningsFor && seesMoney && (
        <WorkerEarnings
          store={store}
          worker={earningsFor}
          canApprove={currentUser?.role === 'owner' || (currentUser?.role === 'manager' && currentUser?.id !== earningsFor.id)}
          canPay={currentUser?.role === 'owner'}
          approver={{ name: currentUser?.role === 'owner' ? 'Owner' : String(currentUser?.name || 'Manager'), role: String(currentUser?.role || 'owner') }}
          onUpdate={onUpdate}
          onClose={() => setEarningsFor(null)}
        />
      )}
    <div className="space-y-4 text-left">
      {/* The title says what the page is; the buttons say what it does. */}
      <div className="flex justify-between items-center gap-3">
        <h2 className="font-display font-bold text-xl text-foreground flex items-center gap-2 min-w-0">
          <Briefcase className="w-5 h-5 text-yellow-500 shrink-0" /> <span className="truncate">{hasTill ? 'Staff Accounts & Shifts' : 'Staff Accounts'}</span>
        </h2>
        {currentUser?.role === 'owner' && (
          <button
            onClick={() => setShowAddModal(true)}
            aria-label="Add Staff Member"
            className={`shrink-0 flex items-center gap-1.5 h-11 px-3 rounded-xl font-display font-bold text-sm ${laundryOwner ? 'border border-primary text-primary' : 'bg-primary text-primary-foreground'}`}
          >
            <UserPlus className="w-4 h-4" /> Add
          </button>
        )}
      </div>

      {currentUser?.role === 'owner' && !laundryOwner && (
        <DeviceRequests store={store} onGoOnline={goOnline} refreshKey={cloudCheck} onState={setCloudState} onAddWorker={() => setShowAddModal(true)} />
      )}
      {justAdded && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-background/85 backdrop-blur-sm" onClick={() => setJustAdded(null)}>
          <ScrollLock />
          <div role="dialog" aria-label="Invite the new worker" className="w-full max-w-sm rounded-2xl bg-card border border-border p-5 text-center space-y-3" onClick={e => e.stopPropagation()}>
            <h3 className="font-display font-black text-lg">{justAdded.name} added{roleWithArticle(justAdded.role) ? ` as ${roleWithArticle(justAdded.role)}` : ''}</h3>
            <p className="text-sm text-muted-foreground">Send {justAdded.name} the invite now? They open it on their phone and enter the PIN you just set.</p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setJustAdded(null)} className="h-11 rounded-xl bg-surface-2 border border-border font-display font-bold">Later</button>
              <button type="button" onClick={() => { const worker = justAdded; setJustAdded(null); void inviteWorker(worker); }} className="h-11 rounded-xl bg-primary text-primary-foreground font-display font-black flex items-center justify-center gap-1.5">
                <Share2 className="w-4 h-4" /> Send invite
              </button>
            </div>
          </div>
        </div>
      )}
      {goingOnline && (
        <CloudAuthModal
          onClose={() => setGoingOnline(false)}
          onAuthSuccess={putShopOnline}
          initialEmail={store.profile?.email || store.managerSettings?.recoveryEmail || ''}
          initialFullName={store.profile?.ownerName || ''}
        />
      )}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Left: Active Shift Tracker. Drawer floats are money, so only for
            somebody trusted with it. */}
        {hasTill && seesMoney && (
        <div className="lg:col-span-1 bg-background border border-border p-5 rounded-2xl space-y-4 h-fit">
          <h3 className="font-display font-bold text-base text-foreground">Shift Controller</h3>
          
          {activeShift ? (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-yellow-500/10 border border-yellow-500/25 space-y-2">
                <p className="text-xs text-yellow-500 font-bold flex items-center gap-1.5 animate-pulse">
                  <Play className="w-3.5 h-3.5 fill-yellow-500" /> Active Shift Running
                </p>
                <div className="text-xs space-y-1 text-muted-foreground">
                  <p>Cashier: <strong className="text-foreground">{activeShift.staffName}</strong></p>
                  <p>Started: <strong className="text-foreground">{new Date(activeShift.startTime).toLocaleTimeString()}</strong></p>
                  <p>Opening Float: <strong className="text-foreground">₦{activeShift.openingCash.toLocaleString()}</strong></p>
                </div>
              </div>

              <div className="space-y-1 text-left">
                <label className="text-xs text-muted-foreground uppercase font-bold">Closing Cash (₦)</label>
                <input 
                  type="number" 
                  value={closingCash}
                  onChange={e => setClosingCash(e.target.value)}
                  placeholder="Count drawer cash e.g. 24500"
                  className="w-full p-2.5 rounded-lg bg-surface-2 border border-border text-foreground text-sm focus:outline-none focus:border-yellow-500"
                />
              </div>

              <button 
                onClick={handleEndShift}
                className="w-full py-2.5 rounded-xl bg-destructive text-white font-display font-bold text-xs flex items-center justify-center gap-1 shadow-md active:scale-95 transition-all cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-white" /> End Shift & Tally Drawer
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1 text-left">
                <label className="text-xs text-muted-foreground uppercase font-bold">Select Employee</label>
                <select 
                  value={activeStaffId}
                  onChange={e => setActiveStaffId(e.target.value)}
                  className="w-full p-2.5 rounded-lg bg-surface-2 border border-border text-foreground text-sm focus:outline-none focus:border-yellow-500"
                >
                  <option value="">Choose Staff...</option>
                  {staffMembers.map(s => (
                    <option key={s.id} value={s.id}>{s.name} ({s.role})</option>
                  ))}
                </select>
              </div>

              <div className="space-y-1 text-left">
                <label className="text-xs text-muted-foreground uppercase font-bold">Opening Drawer Cash (₦)</label>
                <input 
                  type="number" 
                  value={openingCash}
                  onChange={e => setOpeningCash(e.target.value)}
                  placeholder="e.g. 5000"
                  className="w-full p-2.5 rounded-lg bg-surface-2 border border-border text-foreground text-sm focus:outline-none focus:border-yellow-500"
                />
              </div>

              <button 
                onClick={handleStartShift}
                className="w-full py-2.5 rounded-xl bg-yellow-500 hover:bg-yellow-600 text-primary-foreground font-display font-bold text-xs flex items-center justify-center gap-1 shadow-md active:scale-95 transition-all cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-primary-foreground" /> Open Cashier Shift
              </button>
            </div>
          )}
        </div>
        )}

        {/* Right: Accounts list and Shift history */}
        <div className="lg:col-span-2 space-y-4">
          {/* Active Accounts list */}
          <div className="space-y-2">
            {!laundryOwner && <h3 className="font-display font-bold text-sm text-foreground">Your team</h3>}
            {staffMembers.length === 0 ? (
              <div className="text-center py-5 bg-card/30 rounded-2xl border border-dashed border-border/80">
                <p className="text-muted-foreground text-xs">No workers yet. Tap Add.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {staffMembers.map(s => (
                  <div key={s.id} className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-3 text-left">
                    <div className="flex justify-between items-start gap-2">
                      {laundryOwner && <span aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/15 font-display text-lg font-bold text-primary">{s.name.trim().charAt(0).toUpperCase()}</span>}
                      <div className="min-w-0 flex-1">
                        <h4 className="font-display font-bold text-sm text-foreground">{s.name}</h4>
                        {laundryOwner ? (
                          <p className="text-xs capitalize text-muted-foreground">{s.role}{isPerPieceWorker(s) && (s.payType === 'salary_piece' ? ' · Salary + piece work' : ' · Piece work')}</p>
                        ) : (
                        <div className="flex items-center gap-1 mt-1 flex-wrap">
                          <span className="inline-block px-1.5 py-0.5 rounded bg-surface-2 border border-border/80 text-[8px] font-bold text-yellow-500 uppercase">
                            {s.role}
                          </span>
                          {/* How somebody is paid changes what the shop owes
                              them, which is worth seeing on the row rather
                              than only inside the edit form. */}
                          {isPerPieceWorker(s) && (
                            <span className="inline-block px-1.5 py-0.5 rounded bg-primary/15 border border-primary/30 text-[8px] font-bold text-primary uppercase">
                              {s.payType === 'salary_piece' ? 'salary + piece' : 'per piece'}
                            </span>
                          )}
                          {seesMoney && isSalaried(s) && (
                            <span className="inline-block px-1.5 py-0.5 rounded bg-surface-2 border border-border/80 text-[8px] font-bold text-muted-foreground uppercase">
                              paid {payDayInWords(s).replace(/ of every month$/, '').replace(/^the /, '')}
                            </span>
                          )}
                          {s.role === 'supervisor' && s.permissions.money && (
                            <span className="inline-block px-1.5 py-0.5 rounded bg-success/10 border border-success/30 text-[8px] font-bold text-success uppercase">
                              sees money
                            </span>
                          )}
                        </div>
                        )}
                      </div>
                      {laundryOwner && (
                        <button type="button" aria-label={`Manage ${s.name}`} aria-expanded={actionsFor === s.id} onClick={() => setActionsFor(current => current === s.id ? null : s.id)} className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-border bg-surface-2">
                          <MoreHorizontal className="h-5 w-5" />
                        </button>
                      )}
                      {currentUser?.role === 'owner' && !laundryOwner && (
                        <div className="flex items-center gap-1">
                          {/* So a worker already on the team can be sent the
                              link to use the shop on their own phone. */}
                          {cloudState === 'signin' || cloudState === 'notOnline' ? (
                            <button onClick={goOnline} aria-label={`Sync to invite ${s.name}`} className="h-7 px-2 rounded bg-surface-2 border border-border text-muted-foreground text-[11px] font-display font-bold flex items-center gap-1 transition-all">
                              <Cloud className="w-3 h-3" /> Sync
                            </button>
                          ) : (
                            <button onClick={() => void inviteWorker(s)} aria-label={`Invite ${s.name}`} className="h-7 px-2 rounded bg-primary text-primary-foreground text-[11px] font-display font-bold flex items-center gap-1 transition-all">
                              <Share2 className="w-3 h-3" /> Invite
                            </button>
                          )}
                          <button onClick={() => setReportFor(s)} aria-label={`Work report for ${s.name}`} className="h-7 px-2 rounded bg-surface-2 border border-border text-foreground text-[11px] font-display font-bold flex items-center gap-1 transition-all">
                            <FileText className="w-3 h-3" /> Report
                          </button>
                          <button onClick={() => startEdit(s)} className="p-1.5 rounded bg-surface-2 border border-border text-muted-foreground hover:text-yellow-500 transition-all">
                            <Edit className="w-3 h-3" />
                          </button>
                          {/* Leaving, not deleting: what they are still owed is
                              paid, and they move to Past workers. */}
                          <button onClick={() => setLeavingFor(s)} aria-label={`${s.name} left`} className="h-7 px-2 rounded bg-surface-2 border border-yellow-500/60 text-yellow-600 dark:text-yellow-400 text-[11px] font-display font-bold flex items-center gap-1 transition-all">
                            <DoorOpen className="w-3 h-3" /> Left
                          </button>
                        </div>
                      )}
                    </div>

                    {laundryOwner && actionsFor === s.id && (
                      <div className="flex flex-wrap gap-2 border-t border-border pt-2 text-xs font-bold">
                        <button type="button" onClick={() => { setActionsFor(null); void inviteWorker(s); }} className="min-h-10 rounded-lg bg-primary px-3 text-primary-foreground flex items-center gap-1.5"><Share2 className="h-3.5 w-3.5" /> Share link</button>
                        <button type="button" onClick={() => { setActionsFor(null); startEdit(s); }} className="min-h-10 rounded-lg bg-surface-2 px-3">Edit worker</button>
                        <button type="button" onClick={() => { setActionsFor(null); setLeavingFor(s); }} className="min-h-10 rounded-lg bg-surface-2 px-3">Mark as left</button>
                      </div>
                    )}
                    {laundryOwner && (
                      <button type="button" onClick={() => setReportFor(s)} aria-label={`View weekly activity for ${s.name}`} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary px-2 text-sm font-display font-bold text-primary-foreground">
                        <Calendar className="h-4 w-4" /> View weekly activity
                      </button>
                    )}

                    {/* What each worker can open is in their edit form; four
                        grey chips on every card repeated it as noise. */}

                    {/*
                      Recording work and being paid are the two things a
                      per-piece worker's row is for. Attendance stays where it
                      is: somebody can turn up all day and iron nothing, and
                      the shop owes them for the ironing either way.
                    */}
                    {isPerPieceWorker(s) && (
                      <div className="flex gap-1.5">
                        <button
                          onClick={() => setRecordingFor(s)}
                          className={`flex-1 h-11 rounded-lg text-xs font-display font-bold ${laundryOwner ? 'border border-border bg-surface-2' : 'bg-primary text-primary-foreground'}`}
                        >
                          Record work
                        </button>
                        {/* What a worker is paid is money. Without it, a
                            supervisor still sees that work is waiting. */}
                        {seesMoney ? (
                          <button
                            onClick={() => setEarningsFor(s)}
                            className="flex-1 h-11 rounded-lg bg-surface-2 border border-border text-xs font-display font-bold"
                          >
                            Earnings
                            {pendingFor(s.id) > 0 && (
                              <span className="ml-1 inline-flex items-center justify-center min-w-[15px] h-[15px] px-1 rounded-full bg-destructive text-white text-[8px] font-bold">
                                {pendingFor(s.id)}
                              </span>
                            )}
                          </button>
                        ) : pendingFor(s.id) > 0 ? (
                          <span className="flex-1 h-9 rounded-lg bg-surface-2 border border-border text-[11px] font-display font-bold text-muted-foreground flex items-center justify-center">
                            {pendingFor(s.id)} waiting for approval
                          </span>
                        ) : null}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* People who left: kept for their history, folded shut. */}
            {currentUser?.role === 'owner' && pastStaff.length > 0 && (
              <div className="pt-1" data-past-workers>
                <button
                  type="button"
                  onClick={() => setShowPast(open => !open)}
                  aria-expanded={showPast}
                  className="w-full flex items-center justify-between h-9 px-1 text-sm font-display font-bold text-muted-foreground"
                >
                  <span>Past workers ({pastStaff.length})</span>
                  <ChevronDown className={`w-4 h-4 transition-transform ${showPast ? 'rotate-180' : ''}`} />
                </button>
                {showPast && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {pastStaff.map(s => (
                      <div key={s.id} className="p-3 rounded-xl bg-background border border-border/70 text-left space-y-2">
                        <div>
                          <h4 className="font-display font-bold text-sm text-foreground">{s.name}</h4>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            Left {s.leftAt ? new Date(s.leftAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''}
                            {' · '}
                            {s.lastPay ? `last pay ₦${s.lastPay.amount.toLocaleString()} ${s.lastPay.paidFrom === 'bank' ? 'by transfer' : 'cash'}` : 'nothing paid on leaving'}
                          </p>
                        </div>
                        <div className="flex gap-1.5">
                          <button onClick={() => setReportFor(s)} aria-label={`Work report for ${s.name}`} className="h-7 px-2 rounded bg-surface-2 border border-border text-foreground text-[11px] font-display font-bold flex items-center gap-1">
                            <FileText className="w-3 h-3" /> Report
                          </button>
                          {laundryOwner && isPerPieceWorker(s) && (
                            <button type="button" onClick={() => setEarningsFor(s)} aria-label={`Earnings for ${s.name}`} className="h-8 rounded-lg border border-border bg-surface-2 px-2 text-xs font-bold">Earnings</button>
                          )}
                          <button onClick={() => { startEdit(s); setBringingBack(true); }} aria-label={`Bring back ${s.name}`} className="h-7 px-2 rounded bg-surface-2 border border-border text-foreground text-[11px] font-display font-bold">
                            Bring back
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Shift Records Tally — drawer floats, so only where there is a
              drawer, and only for somebody trusted with the money. */}
          {hasTill && seesMoney && (
          <div className="space-y-3.5">
            <h3 className="font-display font-bold text-base text-foreground">Completed Shift Tally</h3>
            {shifts.length === 0 ? (
              <div className="text-center py-10 bg-card/30 rounded-2xl border border-dashed border-border/80">
                <p className="text-muted-foreground text-xs">No shift logs stored yet.</p>
              </div>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto no-scrollbar">
                {shifts.map(sh => (
                  <div key={sh.id} className="p-3.5 rounded-xl bg-background border border-border flex justify-between items-center text-xs">
                    <div className="text-left space-y-1">
                      <p className="font-bold text-foreground">{sh.staffName}</p>
                      <p className="text-[10px] text-muted-foreground font-mono">
                        Started: {new Date(sh.startTime).toLocaleDateString()} {new Date(sh.startTime).toLocaleTimeString()}
                      </p>
                      {sh.endTime && (
                        <p className="text-[10px] text-muted-foreground font-mono">
                          Ended: {new Date(sh.endTime).toLocaleTimeString()}
                        </p>
                      )}
                    </div>
                    <div className="text-right space-y-1">
                      <p className="text-muted-foreground">Drawer Float: <strong className="text-foreground">₦{sh.openingCash.toLocaleString()}</strong></p>
                      {sh.closingCash !== undefined && (
                        <p className="text-muted-foreground">Ending Drawer: <strong className="text-yellow-500 font-bold">₦{sh.closingCash.toLocaleString()}</strong></p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          )}
        </div>
      </div>

      {/* A setting, set once - below the team rather than above it. */}
      {laundryOwner ? (
        <div className="divide-y divide-border rounded-xl border border-border bg-card">
          <DeviceRequests compact store={store} onGoOnline={goOnline} refreshKey={cloudCheck} onState={setCloudState} onAddWorker={() => setShowAddModal(true)} />
          <details className="group">
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
              <Receipt className="h-4 w-4 text-muted-foreground" /> Staff expenses
              <ChevronDown className="ml-auto h-4 w-4 text-muted-foreground group-open:rotate-180" />
            </summary>
            <StaffExpenseSettings store={store} onUpdate={onUpdate} compact />
          </details>
        </div>
      ) : currentUser?.role === 'owner' && <StaffExpenseSettings store={store} onUpdate={onUpdate} />}

      {/*
        The worker form, as a sheet whose middle scrolls.

        It sat centred in a fixed box with no height limit, and nothing inside
        it could scroll, so on a phone the top of the form and its Save button
        were off the screen with no way to reach them. It is never taller than
        the screen now: the heading stays at the top, Cancel and Save stay at
        the bottom, and everything between them scrolls. On a phone it rises
        from the bottom edge, where a thumb already is.
      */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4" onClick={() => setShowAddModal(false)}><ScrollLock />
          <form 
            onSubmit={editingStaff ? handleEditStaff : handleAddStaff}
            className="w-full sm:max-w-md max-h-[92dvh] flex flex-col overflow-hidden bg-card border border-border rounded-t-2xl sm:rounded-2xl animate-slide-up"
            onClick={e => e.stopPropagation()}
          >
            <div className="shrink-0 px-5 pt-5 pb-3 border-b border-border/60">
              <h3 className="font-display font-bold text-lg">{bringingBack && editingStaff ? `Bring back ${editingStaff.name}` : editingStaff ? 'Edit worker' : 'Add a worker'}</h3>
              <p className="text-xs text-muted-foreground mt-0.5">{bringingBack ? 'Check their details and give them a new PIN.' : 'Give them a login and choose what they can open.'}</p>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-4 space-y-3.5">
              <div className="space-y-1 text-left">
                <label className="text-xs text-muted-foreground uppercase font-bold">Name</label>
                <input 
                  type="text" 
                  value={name} 
                  onChange={e => setName(e.target.value)}
                  placeholder="e.g. Joy Okafor"
                  className="w-full p-2.5 rounded-lg bg-surface-2 border border-border text-foreground text-sm focus:outline-none focus:border-yellow-500"
                />
              </div>

              <div className="space-y-1 text-left">
                <label className="text-xs text-muted-foreground uppercase font-bold">WhatsApp / Phone Number</label>
                <div className="relative">
                  <input
                    type="text"
                    value={phone}
                    onChange={e => setPhone(e.target.value)}
                    placeholder="e.g. 0801 234 5678"
                    className="w-full p-2.5 pr-11 rounded-lg bg-surface-2 border border-border text-foreground text-sm focus:outline-none focus:border-yellow-500"
                  />
                  <ContactPickButton onPick={(picked, pickedName) => {
                    setPhone(picked);
                    if (pickedName && !name.trim()) setName(pickedName);
                  }} />
                </div>
              </div>

              {/*
                How they are paid, before how much.

                A laundry's ironing is very often done by somebody who comes in
                when there is work, irons forty shirts and goes home. Recording
                them as a monthly wage makes the shop's figures wrong twice
                over: it charges for a salary that is not paid, and it hides
                what those forty shirts actually cost.
              */}
              <div className="space-y-1 text-left">
                <label className="text-xs text-muted-foreground uppercase font-bold">How they are paid</label>
                <div className="grid grid-cols-2 gap-1.5">
                  {([
                    ['monthly', 'Monthly'],
                    ['per_piece', 'Per piece'],
                    ['salary_piece', 'Salary + per piece'],
                    ['none', 'None (owner)'],
                  ] as const).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setPayType(id)}
                      className={`h-10 rounded-lg border text-[11px] font-display font-bold transition-colors ${
                        payType === id ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 border-border text-muted-foreground'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-muted-foreground">
                  {payType === 'per_piece'
                    ? 'Paid for each item they finish. No rate is set until you type one.'
                    : payType === 'salary_piece'
                      ? 'A monthly wage, and paid extra for each item on the tasks you set a rate for - ironing, say.'
                    : payType === 'none'
                      ? 'An owner or family member who is not on the payroll.'
                      : 'A fixed wage every month, whatever the shop takes.'}
                </p>
              </div>

              {/*
                The rates, only where they mean something, and quick to set.

                Pick the task, type the rate once, then tap every item it is
                for. The items are the shop's own price list, so nobody types
                "Shirt" out ten times. "Everything else" is the catch-all, for a
                shop that pays one rate whatever the item. Nothing starts filled
                in: a rate the owner did not type is a rate nobody agreed to.
              */}
              {isPerPieceWorker({ payType }) && (
                <div className="space-y-2.5 text-left rounded-xl border border-primary/25 bg-primary/5 p-3">
                  <p className="text-[11px] font-display font-black text-primary">What they earn per piece</p>

                  <div className="flex flex-wrap gap-1.5">
                    {WORK_TASKS.map(task => (
                      <button
                        key={task.id}
                        type="button"
                        onClick={() => setNewRateTask(task.id)}
                        aria-pressed={newRateTask === task.id}
                        className={`h-8 px-2.5 rounded-lg border text-[11px] font-display font-bold transition-colors ${
                          newRateTask === task.id ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 border-border text-muted-foreground'
                        }`}
                      >
                        {task.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-muted-foreground shrink-0">{taskLabel(newRateTask)} rate</span>
                    <div className="flex items-center gap-1 flex-1 h-9 px-2 rounded-lg bg-surface-2 border border-border">
                      <span className="text-xs text-muted-foreground">₦</span>
                      <input
                        inputMode="numeric"
                        value={rateDraft}
                        onChange={e => setRateDraft(e.target.value.replace(/[^0-9]/g, ''))}
                        placeholder="per piece"
                        aria-label="Rate per piece"
                        className="w-full bg-transparent text-xs outline-none"
                      />
                    </div>
                  </div>

                  <p className="text-[10px] text-muted-foreground">Then tap what this rate is for. Tap again to take it off.</p>
                  <div className="flex flex-wrap gap-1.5">
                    {[ANY_GARMENT, ...clothingTypes].map(garment => {
                      const set = pieceRates.find(rate => sameItem(rate, newRateTask, garment) && rate.rate > 0);
                      return (
                        <button
                          key={garment}
                          type="button"
                          onClick={() => toggleRate(garment)}
                          aria-pressed={Boolean(set)}
                          className={`h-8 px-2.5 rounded-full border text-[11px] font-display font-bold flex items-center gap-1 transition-colors ${
                            set ? 'bg-primary/15 border-primary text-foreground' : 'bg-surface-2 border-border text-muted-foreground'
                          }`}
                        >
                          {set && <Check className="w-3 h-3 text-primary" />}
                          {garment === ANY_GARMENT ? 'Everything else' : garment}
                          {set && <span className="text-primary">₦{set.rate}</span>}
                        </button>
                      );
                    })}
                  </div>

                  {/* An item that is not on the price list yet. */}
                  <div className="flex gap-1.5">
                    <input
                      value={newRateGarment}
                      onChange={e => setNewRateGarment(e.target.value)}
                      placeholder="Other item, e.g. Native Wear"
                      className="flex-1 min-w-0 h-9 rounded-lg bg-surface-2 border border-border text-[11px] px-2 outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const garment = newRateGarment.trim();
                        if (garment && giveRate(garment)) setNewRateGarment('');
                      }}
                      className="h-9 px-3 rounded-lg bg-primary text-primary-foreground text-[11px] font-display font-black"
                    >
                      Add
                    </button>
                  </div>

                  {/* Every rate set so far, each one editable on its own. */}
                  {pieceRates.length > 0 && (
                    <div className="pt-2 border-t border-primary/15 space-y-1.5">
                      <p className="text-[10px] uppercase font-bold text-muted-foreground">Rates set · change any one</p>
                      {WORK_TASKS.flatMap(task => pieceRates
                        .filter(rate => rate.task === task.id)
                        .sort((a, b) => (a.garmentType === ANY_GARMENT) === (b.garmentType === ANY_GARMENT)
                          ? a.garmentType.localeCompare(b.garmentType)
                          : a.garmentType === ANY_GARMENT ? 1 : -1)
                        .map(rate => {
                          const item = rate.garmentType === ANY_GARMENT ? 'Everything else' : rate.garmentType;
                          return (
                            <div key={`${rate.task}-${rate.garmentType}`} className="flex items-center gap-2">
                              <span className="text-[11px] w-20 shrink-0 truncate text-muted-foreground">{task.label}</span>
                              <span className="text-[11px] flex-1 min-w-0 truncate">{item}</span>
                              <div className="flex items-center gap-1 w-20 h-8 px-2 rounded-lg bg-surface-2 border border-border">
                                <span className="text-xs text-muted-foreground">₦</span>
                                <input
                                  inputMode="numeric"
                                  value={rateFor(rate.task, rate.garmentType)}
                                  onChange={e => changeRate(rate.task, rate.garmentType, e.target.value)}
                                  aria-label={`${task.label} rate for ${item}`}
                                  className="w-full bg-transparent text-xs outline-none"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => setPieceRates(list => list.filter(entry => !sameItem(entry, rate.task, rate.garmentType)))}
                                aria-label={`Remove ${task.label} rate for ${item}`}
                                className="w-8 h-8 shrink-0 rounded-lg flex items-center justify-center text-muted-foreground hover:text-destructive"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          );
                        }))}
                    </div>
                  )}
                </div>
              )}

              {hasMonthlySalary({ payType }) && (
              <div className="space-y-1 text-left">
                <label className="text-xs text-muted-foreground uppercase font-bold">Monthly salary</label>
                <div className="flex items-center gap-2 w-full p-2.5 rounded-lg bg-surface-2 border border-border">
                  <span className="text-sm text-muted-foreground">₦</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={salary}
                    onChange={e => setSalary(e.target.value.replace(/[^0-9]/g, ''))}
                    placeholder="Leave blank if not on a wage"
                    className="w-full bg-transparent text-foreground text-sm focus:outline-none"
                  />
                </div>
                {Number(salary) > 0 && (
                  <div className="pt-2 space-y-1" data-payday-field>
                    <label htmlFor="staff-pay-day" className="text-xs text-muted-foreground uppercase font-bold">Payday</label>
                    <select
                      id="staff-pay-day"
                      value={payDay}
                      onChange={e => setPayDay(e.target.value)}
                      className="w-full p-2.5 rounded-lg bg-surface-2 border border-border text-foreground text-sm focus:outline-none focus:border-yellow-500"
                    >
                      <option value="">Last day of the month</option>
                      {Array.from({ length: 28 }, (_, index) => index + 1).map(day => (
                        <option key={day} value={String(day)}>{payDayInWords({ payDay: day }).replace(/ of every month$/, '').replace(/^the /, 'The ')} of the month</option>
                      ))}
                    </select>
                    <p className="text-[11px] text-muted-foreground leading-snug">On this day you are asked whether {name.trim() || 'they'} {name.trim() ? 'was' : 'were'} paid. One tap records it.</p>
                  </div>
                )}
              </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div className="space-y-1 text-left">
                  <label className="text-xs text-muted-foreground uppercase font-bold">Role</label>
                  <select 
                    value={role} 
                    onChange={e => setRole(e.target.value as any)}
                    className="w-full p-2.5 rounded-lg bg-surface-2 border border-border text-foreground text-sm focus:outline-none focus:border-yellow-500"
                  >
                    {/* A laundry has no cashier and no stockroom, so leading
                        with those two made the list read like somebody else's
                        business. The trades that do keep them. */}
                    {hasTill && <option value="cashier">Cashier — sells and takes payment</option>}
                    <option value="attendant">Attendant — takes work in and hands it back</option>
                    {hasTill && <option value="inventory">Inventory Staff — stock and suppliers</option>}
                    <option value="supervisor">Supervisor — sees the work and the team</option>
                    <option value="accountant">Accountant — money and reports</option>
                    <option value="manager">Manager — everything except settings</option>
                    <option value="custom">Custom role — you choose</option>
                  </select>
                </div>

                <div className="space-y-1 text-left">
                  <label className="text-xs text-muted-foreground uppercase font-bold">
                    PIN (4 digits)
                  </label>
                  <input 
                    type="password" 
                    maxLength={4}
                    value={pin} 
                    onChange={e => setPin(e.target.value.replace(/[^0-9]/g, ''))}
                    placeholder={editingStaff && !bringingBack ? "Leave blank to keep" : "e.g. 1234"}
                    className="w-full p-2.5 rounded-lg bg-surface-2 border border-border text-foreground text-sm focus:outline-none focus:border-yellow-500 font-mono text-center"
                  />
                </div>
              </div>

              {/* Permissions switches checklist */}
              <div className="space-y-2 text-left">
                <label className="text-xs text-muted-foreground uppercase font-bold">What they can open</label>
                {role === 'custom' ? (
                  <div className="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-surface-2 border border-border">
                    <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={salesAccess}
                        onChange={e => setSalesAccess(e.target.checked)}
                        className="rounded accent-yellow-500 w-4 h-4 border border-border"
                      />
                      {hasTill ? 'Sales access' : 'Take orders'}
                    </label>
                    <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={inventoryAccess}
                        onChange={e => setInventoryAccess(e.target.checked)}
                        className="rounded accent-yellow-500 w-4 h-4 border border-border"
                      />
                      {hasTill ? 'Inventory access' : 'Price list'}
                    </label>
                    <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={reportsAccess}
                        onChange={e => setReportsAccess(e.target.checked)}
                        className="rounded accent-yellow-500 w-4 h-4 border border-border"
                      />
                      {hasTill ? 'Reports & ROI access' : 'Reports'}
                    </label>
                    <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={settingsAccess}
                        onChange={e => setSettingsAccess(e.target.checked)}
                        className="rounded accent-yellow-500 w-4 h-4 border border-border"
                      />
                      {hasTill ? 'Store settings access' : 'Settings'}
                    </label>
                  </div>
                ) : (
                  <div className="p-3 rounded-xl bg-surface-2 border border-border">
                    <ul className="space-y-1">
                      {roleOpens(role, hasTill).map(item => (
                        <li key={item} className="text-xs text-foreground flex items-start gap-2">
                          <span className="text-primary mt-0.5">•</span> {item}
                        </li>
                      ))}
                    </ul>
                    {/*
                      A supervisor runs the floor, not the books. The money -
                      sales amounts, the cash drawer, what workers are paid -
                      stays hidden unless the owner trusts this person with it.
                    */}
                    {role === 'supervisor' && (
                      <label className="mt-2.5 pt-2.5 border-t border-border flex items-center justify-between gap-3 cursor-pointer">
                        <span className="min-w-0">
                          <span className="block text-xs font-display font-bold text-foreground">Can see money</span>
                          <span className="block text-[10px] text-muted-foreground leading-snug">
                            {moneyAccess ? 'Sales amounts, the cash drawer and worker pay.' : 'Off: no sales amounts, cash drawer or worker pay.'}
                          </span>
                        </span>
                        <input
                          type="checkbox"
                          checked={moneyAccess}
                          onChange={e => setMoneyAccess(e.target.checked)}
                          aria-label="Can see money"
                          className="rounded accent-yellow-500 w-4 h-4 border border-border shrink-0"
                        />
                      </label>
                    )}
                    <p className="text-[10px] text-muted-foreground mt-2 leading-snug">
                      Pick <b>Custom role</b> if you want to choose each one yourself.
                    </p>
                  </div>
                )}
              </div>
            </div>

            <div className="shrink-0 flex gap-2 px-5 pt-3 border-t border-border/60" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
              <button type="button" onClick={resetForm} className="flex-1 py-2.5 rounded-xl bg-surface-2 border border-border text-xs font-display font-bold active:scale-95 transition-all cursor-pointer">
                Cancel
              </button>
              <button type="submit" className="flex-1 py-2.5 rounded-xl bg-yellow-500 text-primary-foreground text-xs font-display font-bold active:scale-95 transition-all cursor-pointer">
                {editingStaff ? 'Save changes' : 'Add worker'}
              </button>
            </div>
          </form>
        </div>
      )}

      {leavingFor && (
        <WorkerLeavingSheet store={store} member={leavingFor} onUpdate={onUpdate} onClose={() => setLeavingFor(null)} />
      )}
    </div>
    </>
  );
}
