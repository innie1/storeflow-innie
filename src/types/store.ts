import type { PhoneAlertKey } from '@/lib/phone-alerts';
export interface PriceHistoryEntry {
  costPrice: number;
  date: string;
  supplierName?: string;
}

export interface Product {
  id: string;
  name: string;
  costPrice: number;
  sellingPrice: number;
  quantity: number;
  category: string;
  initialQuantity?: number;
  addedAt?: string;
  barcode?: string;
  priceHistory?: PriceHistoryEntry[];
  discontinued?: boolean;
  isCartonSingleEnabled?: boolean;
  singlesPerCarton?: number;
  singleSellingPrice?: number;
  sellAsSinglesByDefault?: boolean;
  restock_count?: number;
  units_sold?: number;
  total_revenue?: number;
  total_profit?: number;
  first_sale_at?: string;
  last_sold_at?: string;
  voiceAliases?: string[]; // alternate spoken names learned from Simple Mode voice corrections (e.g. "gary" -> Garri)
  unit?: 'pcs' | 'kg' | 'liter' | 'load' | 'bundle'; // how this item is sold — pcs (default) or by weight/volume/load/bundle for service-type stores
  isService?: boolean; // true for laundry-style named services (Wash & Iron, Express Service) — no stock tracking, has a turnaround time instead
  turnaround?: string; // e.g. "Same day", "24 hours", "48 hours", "3 days", "1 week" — only meaningful when isService is true
  needsStockSetup?: boolean; // true when product was auto-created from a sale and hasn't had cost price / stock confirmed by the owner yet
  source?: 'voice_sale' | 'manual' | 'scan'; // how this product was first created
  backorderedQty?: number; // units sold while stock was at 0 (only when backorderSellingEnabled is on) — owed stock, settled via sync or cleared via delete
  reorderLevel?: number; // owner-set (or Auto Fix-set) stock threshold that should trigger a restock advice card
  // Both of these were read across the app — the inventory rows, the product
  // detail sheet, Settings, the services catalogue and the published
  // storefront — without ever being declared, so they were always undefined
  // and nothing could ever set them. Product photos simply never appeared.
  image?: string;        // data URL, downscaled on upload by lib/downscale-image
  description?: string;  // shown on the storefront and on service listings
  promoPrice?: number; // temporary discounted sellingPrice, set by Auto Fix "create promotion" or manually
  promoUntil?: string; // ISO date the promo price expires — POS/customer app should stop honoring it after this
  promoReason?: string; // short human-readable reason the promo was created (e.g. "Clearing dead stock")
}

export interface InventoryMovement {
  id: string;
  productId: string;
  movementType: 'Restock' | 'Sale' | 'Transfer' | 'Return' | 'Adjustment';
  quantity: number;
  date: string; // ISO String
  user: string;
  source: string;
}


export interface Restock {
  id: string;
  productId: string;
  productName: string;
  quantity: number;
  costPrice: number;
  total: number;
  date: string;
  batchId?: string;
  funding?: 'balance' | 'new_money';
  /** Who received the stock, as on a sale (see src/lib/recorded-by.ts). */
  recordedByName?: string;
  recordedByRole?: string;
}

export type PaymentMethod = 'cash' | 'transfer' | 'pos' | 'mixed';

export interface PaymentAllocation { cash: number; bank: number; }

export interface Sale {
  /** A return: the sale line it takes back, and why. Its quantity and money are negative. */
  returnOf?: string;
  returnReason?: string;
  saleType?: 'carton' | 'single';
  stockQuantity?: number; // historical stock-unit deduction
  baseQuantity?: number; // pieces for packs; native units otherwise
  unitsPerStockUnit?: number;
  backorderQuantity?: number; // still unfulfilled, in base units
  costAtSale?: number;
  paymentAllocation?: PaymentAllocation;
  customerId?: string;
  id: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  total: number;
  profit: number;
  date: string;
  pendingPaymentId?: string;
  paymentMethod?: PaymentMethod;
  transactionId?: string;
  /**
   * What the customer actually handed over, and what went back to them.
   *
   * The shop is paid the price of the goods; the rest is the customer's money
   * passing through the drawer, so neither figure is income and neither is
   * added to anything. They are written once per checkout, on the row that
   * opens it, because a customer hands over one amount for the whole basket
   * and not one per line - putting it on every line would have each of three
   * items claiming the same 2,000.
   */
  amountTendered?: number;
  changeGiven?: number;
  channel?: 'in_store' | 'online_order'; // where the sale came from — powers the Online vs In-Store split in Sales History
  /**
   * Who put this record in, and the role they held at the time.
   *
   * The actor was already passed into recordSale and used only for the
   * activity log, so once a shop had two people working nothing on the record
   * itself said who did it.
   */
  recordedByName?: string;
  recordedByRole?: string;
  recordedById?: string;
}

export interface PendingPaymentItem {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
}

export interface PendingPaymentEvent {
  /** Who received this money, which need not be who took the work in. */
  takenBy?: string;
  takenById?: string;
  allocation?: PaymentAllocation;
  /** Paid at the till with the sale itself, so already on the sale lines. */
  atCheckout?: boolean;
  date: string;
  amount: number;
  method?: PaymentMethod;
  note?: string;
}

/** Why a laundry payment was undone, as the owner picked it. */
export type UndoReason = 'Wrong cash/transfer' | 'Typed twice' | 'Wrong amount' | 'Wrong customer' | 'Gave money back' | 'Other';

/**
 * A payment that was undone. Kept on its bundle so Reports can still show it,
 * crossed out, with who undid it and why. It no longer counts as money in.
 */
export interface UndonePayment {
  saleId?: string;
  productName?: string;
  date: string;
  amount: number;
  method?: PaymentMethod;
  takenBy?: string;
  undoneAt: string;
  undoneBy: string;
  undoneByRole?: string;
  reason: UndoReason;
}

export interface PendingPayment {
  /**
   * A laundry debt this phone only knows from taking money on it: the bundle
   * was taken in elsewhere, so nothing here is the taking-in. See
   * laundryPaymentsTakenHere.
   */
  takenInElsewhere?: boolean;
  /** Payments on this bundle that were undone, newest last. See UndonePayment. */
  undonePayments?: UndonePayment[];
  writtenOffAmount?: number;
  writtenOffAt?: string;
  id: string;
  /**
   * Which customer this is owed by, by internal id.
   *
   * The name and the number are how a person is found; this is who they are.
   * Two customers may share a name and neither may have given a number, and
   * without this their debts are one pile filed under a string - so the app
   * would show both of them owing what one of them owes.
   *
   * Absent on everything recorded before this existed, which is why the debt
   * lookup still falls back to matching by number and then by name.
   */
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  customerNote?: string;
  items: PendingPaymentItem[];
  total: number;
  paid: number;
  balance: number;
  dueDate?: string;
  /**
   * The day the owner wrote down for it to be paid, from Money owed. Kept
   * apart from dueDate, which on a laundry bundle is the day it is ready.
   */
  payBy?: string;
  createdAt: string;
  status: 'pending' | 'paid' | 'written_off';
  events: PendingPaymentEvent[];
  saleIds: string[];
}

/**
 * 'Consumables' is soap, bleach, starch, diesel - what a service shop uses up
 * doing the work. It is deliberately NOT 'Restock': a restock converts cash
 * into goods the shop still owns, so it is kept out of profit. Detergent is
 * gone once the wash is done, which makes it a real cost of trading.
 */
/*
 * 'Piece work' is separate from 'Salaries' on purpose. A salary is owed every
 * month whether or not a single shirt is ironed; piece work is owed only for
 * shirts that were. Putting them in one category would make the break-even
 * target treat a variable cost as a fixed one and set it far too high in a
 * quiet month.
 */
export type ExpenseCategory = 'Restock' | 'Consumables' | 'Rent' | 'Utilities' | 'Salaries' | 'Piece work' | 'Transport' | 'Losses' | 'Other';

/** A supply a service shop buys and uses up. */
export interface SupplyItem {
  id: string;
  name: string;
  /** What it is measured in - bag, litre, keg, carton. */
  unit?: string;
  /**
   * Raised by whoever notices the shelf is empty, cleared when it is bought.
   * Reporting this must never require permission to see money: the attendant
   * who runs out of starch is rarely the person who pays for it.
   */
  lowSince?: string;
  lowReportedBy?: string;
  lastPurchasedAt?: string;
  lastPurchaseCost?: number;
  stockCount?: { quantity: number; at: string; unit?: string };
  lowStockAt?: number;
  bagsPerReadyOrder?: number;
}

/**
 * A merchant correcting a tracked balance against what they actually hold.
 * Recorded rather than applied silently, so the books show that the figure was
 * corrected by hand, when, and by how much.
 */
export interface BalanceAdjustment {
  id: string;
  date: string; // ISO
  account: 'cash' | 'bank' | 'wallet';
  from: number;
  to: number;
  difference: number;
  reason?: string;
  actorName?: string;
}

export interface Expense {
  recurringBillId?: string;
  billDueDate?: string;
  supplyPurchase?: { supplyId: string; packs: number; unitsPerPack: number };
  id: string;
  amount: number;
  category: ExpenseCategory;
  date: string; // ISO
  note?: string;
  source?: 'manual' | 'restock';
  restockBatchId?: string; // to link expense to a restock event
  /**
   * Which balance the money left. Absent means cash, because every expense
   * recorded before this existed was taken from cash.
   */
  paidFrom?: ExpensePaidFrom;
  /** What this expense actually took from each balance, so a delete gives back exactly that. */
  takenFrom?: Partial<Record<'cashBalance' | 'bankBalance' | 'walletBalance', number>>;
  /**
   * The worker who spent it, when it was not the owner. Absent means the
   * owner, which is who recorded every expense before staff could.
   */
  recordedBy?: ExpenseRecorder;
  /** When the owner agreed a staff expense, if it had to wait. */
  approvedAt?: string;
  /**
   * For a consumable, which thing it bought - "detergent", "starch". Buys of
   * the same thing are measured against each other to see how long one lasts.
   */
  supply?: string;
  /** The expense form already classified this entry. */
  categoryConfirmed?: boolean;
  /** For a salary: which staff member it paid, by id. */
  paidTo?: string;
  /** For a salary: the month it was for, "2026-11". */
  payMonth?: string;
}

export type ExpensePaidFrom = 'cash' | 'bank' | 'wallet';

export interface ExpenseRecorder {
  staffId: string;
  name: string;
  role: string;
}

/**
 * An expense a worker reported, and what became of it.
 *
 * Kept apart from `expenses` on purpose. Twenty-odd places add up the expense
 * book - reports, break-even, the cash drawer, profit, Flow - and an expense
 * still waiting for the owner must not reach any of them. Rather than teach
 * each one to skip it, a waiting expense simply is not in the book. Approval
 * puts it there once, through addExpense like every other expense; rejection
 * never does. Nothing adds these up, so an approved one is never counted
 * twice.
 */
export interface StaffExpenseRequest {
  id: string;
  amount: number;
  category: ExpenseCategory;
  note: string;
  /** The day the money was spent. */
  date: string;
  paidFrom: ExpensePaidFrom;
  recordedBy: ExpenseRecorder;
  /** When the worker told the app. */
  recordedAt: string;
  status: 'pending' | 'approved' | 'rejected';
  /** Approved without waiting: the shop records straight away, or it was under the limit. */
  autoApproved?: boolean;
  decidedAt?: string;
  /** The entry in the expense book, once approved. */
  expenseId?: string;
}

/** What a service says, as a manager may change it. */
export interface ServiceFields {
  name?: string;
  description?: string;
  sellingPrice?: number;
  turnaround?: string;
  servicePricing?: string;
  discontinued?: boolean;
  /** Item prices, only the items that change. */
  garmentPrices?: Record<string, number>;
  /** Items renamed, for the whole price list: Pillowcase to Uniform. */
  itemRenames?: { from: string; to: string }[];
  /** Items the shop does not have yet. */
  addItems?: string[];
}

/**
 * A change to a service or its prices from a manager's phone, waiting for the
 * owner. The cloud never applies one itself: prices decide the shop, so the
 * owner is told and the change counts only once they approve it.
 */
export interface ServiceChangeRequest {
  id: string;
  serviceId: string;
  serviceName: string;
  /** A service the shop does not have yet. */
  isNew?: boolean;
  before: ServiceFields;
  proposed: ServiceFields;
  _fromStaff: { staffId: string; name: string; at: string };
  status: 'pending' | 'approved' | 'rejected' | 'superseded';
  decidedAt?: string;
  decidedBy?: string;
}

export interface StoreProfile {
  /*
   * Optional for the same reason as ManagerSettings.enabled: every reader
   * already falls back (`profile.storeType || store.category || 'Retail
   * Store'`), and StoreAccess builds a profile without it during setup, before
   * the shop has picked a trade.
   */
  storeType?: string;
  /*
   * Optional for the same reason, and on the same evidence: every reader
   * already guards them (`profile.phone && <p>`, `profile.location ? ... :
   * ''`), because a shop that has not filled in its address has none of
   * them. Declaring them required meant that any code merging one profile
   * into another - restoring a backup, saving a logo - produced a value the
   * compiler rejected while the app handled it correctly.
   */
  location?: string;
  phone?: string;
  /** The shop's electricity meter number, for staff buying a light token. */
  meterNumber?: string;
  email?: string;
  photo?: string;        // base64 data URL of store logo / profile photo
  logoStyle?: string;    // selected pre-designed logo style
  payment?: PaymentInfo; // how customers can pay this store
  website?: string;
  openingTime?: string;  // "07:00"
  closingTime?: string;  // "21:00"
  openingDate?: string;  // YYYY-MM-DD
  employees?: number;
  ownerName?: string;
  rent?: RentInfo;
  uniqueCode?: string;
}

export type RentFrequency = 'monthly' | 'quarterly' | 'yearly';

export interface RentInfo {
  isRented: boolean;
  amount?: number;
  frequency?: RentFrequency;
  dueDate?: string;      // ISO date of next due
  landlordName?: string;
  landlordContact?: string;
}

export interface PaymentInfo {
  bankName?: string;
  accountName?: string;
  accountNumber?: string;
  paymentLink?: string;
  acceptWebsiteOrders?: boolean;
  acceptWebsitePayments?: boolean;
}


export type TrashKind = 'product' | 'sale' | 'expense';

export interface TrashItem {
  id: string;          // trash entry id
  kind: TrashKind;
  deletedAt: string;   // ISO
  payload: Product | Sale | Expense;
  saleUndo?: {
    sales: Sale[];
    pending: PendingPayment[];
    allocation: PaymentAllocation;
    stock: { productId: string; baseQuantity: number; backorderQuantity: number }[];
    customers: { id: string; purchases: number; debt: number; visits: number; points: number; history?: Customer['purchaseHistory'] }[];
  };
}

export interface Investment {
  id: string;
  amount: number;
  note: string;
  date: string; // ISO
  type: 'initial' | 'additional'; // initial = first investment, additional = new money in
  source?: string;
  reason?: string;
}

export interface Loan {
  id: string;
  amount: number;
  source: string;
  date: string;
  note?: string;
  status: 'active' | 'repaid';
  dueDate?: string;          // optional expected repayment date, powers reminders
  lastReminderDate?: string; // last time a due/overdue reminder was sent for this loan
}

export interface RecurringBill {
  firstDueDate?: string;
  id: string;
  label: string;
  amount: number;
  category: ExpenseCategory;
  frequency: 'weekly' | 'monthly';
  nextDueDate: string;       // ISO date of the next occurrence; auto-advances after a reminder cycle passes
  lastReminderDate?: string; // last time a reminder was sent for the current nextDueDate
  active: boolean;
}

export interface Withdrawal {
  id: string;
  amount: number;
  date: string;
  note?: string;
}

export type StoreCategory = 'retail' | 'restaurant' | 'games' | 'other';
// Broader, customer-facing store type — drives how the customer app presents intake
// (product grid vs a service form) and how items are priced (per piece vs per kg/liter).
// Distinct from StoreCategory and editable anytime from Settings, not just at signup.
export type StoreType = 'provision' | 'clothing' | 'food' | 'electronics' | 'laundry' | 'gas_filling' | 'restaurant' | 'games' | 'other';

export interface GameService {
  id: string;
  name: string;
  icon: string;
  price: number;
  enabled: boolean;
  order: number;
}

export interface GameSession {
  id: string;
  gameId: string;
  gameName: string;
  amount: number;
  players: number;
  duration?: number; // minutes
  notes?: string;
  date: string; // ISO
}

export interface CustomerRequest {
  id: string;
  text: string;
  date: string;
  fulfilled?: boolean;
}

export interface ScanEvent {
  id: string;
  kind: 'qr' | 'barcode';
  purpose: string;       // e.g. 'product', 'store', 'checkout-lookup', 'inventory-lookup'
  productId?: string;
  productName?: string;
  matched: boolean;      // whether the scan resolved to something recognizable
  date: string;
}

export interface FlowNotification {
  id: string;
  text: string;
  icon: string;
  tone: 'success' | 'warning' | 'info' | 'danger';
  date: string;
  read: boolean;
  title?: string;
  description?: string;
  actionLabel?: string;
  actionTab?: string;
  actionParam?: string; // optional extra signal for the destination tab, e.g. 'openRestock' to auto-open Smart Restock Engine
  /*
   * What kind of notification this is, so the switches on the Notifications
   * screen can be honoured. See notification-gate. Optional, and an absent
   * category always goes through - failing towards showing somebody something
   * is safer than silently swallowing it.
   */
  category?: import('@/lib/notification-gate').NotificationCategory;
}

export interface MemoryEntry {
  type: 'product' | 'expense' | 'sale';
  data: Product | Expense | Sale;
  deletedAt: string;
  summary?: string; // e.g. "Coca-Cola: ₦52,000 revenue over 6 months"
}

export type SavingsFrequency = 'daily' | 'weekly' | 'monthly';

export interface SalesTarget {
  mode: 'auto' | 'manual';       // auto = app decides cadence + amount from selling history; manual = owner set it
  period?: 'daily' | 'weekly';   // only meaningful when mode is 'manual' — owner's chosen cadence
  amount?: number;               // only meaningful when mode is 'manual' — owner's chosen ₦ amount
}

export interface AutoPriceEvent {
  id: string;
  productId: string;
  productName: string;
  oldPrice: number;
  newPrice: number;
  costPrice: number;
  date: string;
  undone?: boolean;
}

export interface SavingsGoal {
  id?: string; // present on every goal once multi-goal support is in use; legacy single-goal data may not have one until first touched
  amount: number;
  label?: string;
  source: 'revenue' | 'profit';
  percentage: number;
  saved: number;
  bankName?: string;
  frequency?: SavingsFrequency;
  dayOfWeek?: string;
  dayOfMonth?: number;
  timeOfDay?: string;
  lastDeductionTime?: string;
  openingSaved?: number;
  archivedAt?: string;
  lastSkippedAt?: string;
  entries?: { id: string; at: string; amount: number; kind: 'scheduled' | 'manual' | 'release' }[];
  autoSaveEnabled?: boolean;
  autoSaveAmount?: number;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  address?: string;
  totalPurchases: number;
  outstandingDebt: number;
  lastPurchaseDate?: string;
  purchaseHistory: { date: string; amount: number; items: string; transactionId?: string }[];
  loyaltyPoints: number;
  visitsCount: number;
  /** Fixes a worker made to this customer's details, newest last, with what they were. */
  staffEdits?: { at: string; by?: string; role?: string; from?: { name?: string; phone?: string; address?: string } }[];
}

export type LaundryEquipmentKind = 'washer' | 'dryer' | 'washer_dryer' | 'iron' | 'other';

export interface LaundryEquipment {
  id: string;
  name: string;
  kind: LaundryEquipmentKind;
  active: boolean;
  capacity?: string;
  notes?: string;
  createdAt: string;
}

export interface Supplier {
  id: string;
  name: string;
  phone: string;
  whatsApp?: string;
  address?: string;
  productsSupplied: string[];
  lastPurchaseDate?: string;
  lastPricePaid?: number;
}

export interface BusinessGoal {
  id: string;
  category: 'revenue' | 'profit' | 'savings' | 'debt' | 'inventory';
  label: string;
  target: number;
  current: number;
  deadline?: string;
  completed: boolean;
}

export interface MemoryEvent {
  id: string;
  type: 'milestone' | 'record';
  title: string;
  date: string;
  description: string;
}

export interface DiaryEntry {
  id: string;
  text: string;
  date: string;
  audioData?: string; // compressed base64 Voice Note data URI
}

/**
 * What a per-piece worker earns for one item of one kind.
 *
 * A garmentType of '*' is the rate for anything not named specifically, so a
 * shop can set "ironing, anything, fifty naira" and then override the native
 * wear that takes three times as long.
 */
/** One claim: this worker did this many of this item, on this job. */
export interface PieceWorkEntry {
  id: string;
  workerId: string;
  workerName: string;
  /** The laundry record the pieces belong to. */
  clientRef: string;
  tagCode: string;
  customerName: string;
  task: string;
  garmentType: string;
  quantity: number;
  /** Copied at the time, so a later rate change never rewrites old work. */
  rate: number;
  amount: number;
  at: string;
  /*
   * Nothing is owed until the owner has looked at it. The worker is claiming
   * work, not recording a fact, and the difference matters when the money is
   * real.
   */
  approved: boolean;
  approvedAt?: string;
  /** When the bundle first became Ready for ironing earnings. */
  readyAt?: string;
  /** Who checked it - the owner, or a manager while the owner was away. */
  approvedBy?: string;
}

export interface WorkerPayment {
  id: string;
  workerId: string;
  workerName: string;
  amount: number;
  at: string;
  note?: string;
  pieceWorkIds?: string[];
}

export interface PieceRate {
  task: string;
  garmentType: string;
  rate: number;
}

export interface StaffMember {
  id: string;
  name: string;
  pin: string;
  /** Salted hash of the PIN; when set, `pin` is left empty. */
  pinHash?: string;
  phone?: string;
  // 'attendant' is the shop-floor role: takes work in, moves it along, hands
  // it back. It exists because there was nothing between cashier, who cannot
  // see orders at all, and manager, who can see the books.
  role: 'owner' | 'admin' | 'manager' | 'cashier' | 'attendant' | 'inventory' | 'accountant' | 'supervisor' | 'custom';
  /**
   * What this person is paid a month.
   *
   * Wages are usually a shop's largest fixed cost after rent, and break-even
   * cannot be right without them - a shop was being told it had covered its
   * month while a salary it had not yet paid was still owed. Optional, because
   * a family member helping out may not be on a wage, and zero is a real
   * answer rather than a missing one.
   */
  monthlySalary?: number;
  /**
   * The day of the month the salary is paid, 1 to 31. Absent means the last
   * day of the month. A 31 in a 30-day month is the 30th. On that day the
   * owner is asked whether it was paid, and a yes records it.
   */
  payDay?: number;
  /** Cash or transfer: how the salary is usually paid, set once from the reminder or Staff. */
  payMethod?: ExpensePaidFrom;
  /** When this person was added, so they are never asked about a payday from before. */
  addedAt?: string;
  /** Only on someone in pastStaff: their last day of work. */
  leftAt?: string;
  /** Only on someone in pastStaff: what they were paid when they left. */
  lastPay?: { amount: number; paidFrom: ExpensePaidFrom; at: string };
  /**
   * How this person is paid.
   *
   * A laundry's ironing is very often done by somebody who comes in when there
   * is work, irons forty shirts and goes home - not on a wage at all. Treating
   * them as a monthly salary makes the break-even target wrong in both
   * directions: it charges the shop for a wage it does not pay, and it hides
   * the real cost of the pieces they did.
   *
   * Absent means monthly, which is what every staff member recorded before
   * this existed was assumed to be.
   */
  /*
   * 'salary_piece' is both: a monthly wage, and by the piece for the tasks
   * that have a rate - an attendant on a salary who is also paid for every
   * shirt she irons.
   */
  payType?: 'monthly' | 'per_piece' | 'salary_piece' | 'none';
  /** What this person earns per piece, by task and item. See piece-work. */
  pieceRates?: PieceRate[];
  permissions: {
    sales: boolean;
    inventory: boolean;
    reports: boolean;
    settings: boolean;
    /**
     * Whether a supervisor may see the shop's money: sales amounts, the cash
     * drawer and what workers are paid. Off unless the owner switches it on
     * for that person. Read only for a supervisor; see permissions.
     */
    money?: boolean;
  };
}

export interface ActivityLog {
  id: string;
  user: string;
  role: string;
  action: string;
  timestamp: string;
}

export interface Shift {
  id: string;
  staffId: string;
  staffName: string;
  startTime: string;
  endTime?: string;
  salesMade: number;
  revenue: number;
  openingCash: number;
  closingCash?: number;
}

export interface CashSession {
  id: string;
  date: string;
  openingCash: number;
  salesCash: number;
  expenses: number;
  expectedCash: number;
  actualCash: number;
  notes?: string;
}

/**
 * A shop audit: what the app said should be in the shop beside what was
 * really counted, signed by the people present. Done when a worker or manager
 * leaves (a handover) or as a spot check. Once signed it is kept as it is:
 * nothing in the app edits a signed audit.
 */
export type ShopAuditReason = 'worker_leaving' | 'manager_leaving' | 'spot_check';
export interface ShopAuditPerson { name: string; role: string; staffId?: string }
export interface ShopAuditSignature extends ShopAuditPerson {
  /** Signed with their own code, or recorded as not there to sign. */
  signed: boolean;
  at: string;
  /** Why they did not sign, when they did not. */
  note?: string;
}
export interface ShopAudit {
  id: string;
  reason: ShopAuditReason;
  startedAt: string;
  signedAt?: string;
  /** Who started it. */
  by: ShopAuditPerson;
  leaving?: ShopAuditPerson;
  takingOver?: ShopAuditPerson;
  /** expected is null when the app has nothing to compare the count with. */
  cash: { expected: number | null; counted?: number; note?: string };
  clothes: { ref: string; tag: string; customer: string; pieces: number; shelf?: string; found?: boolean; note?: string }[];
  stock: { id: string; kind: 'product' | 'supply'; name: string; unit?: string; expected: number | null; counted?: number; note?: string }[];
  owedToUs: { id: string; customer: string; balance: number; queried?: boolean; note?: string }[];
  weOwe: { id: string; label: string; amount: number }[];
  equipment: { id: string; name: string; here?: boolean; note?: string }[];
  signatures: ShopAuditSignature[];
  /** Whether the counts were made the shop's new cash and stock figures. */
  countsApplied?: boolean;
}

export interface LostSale {
  id: string;
  productName: string;
  date: string;
  quantity: number;
}

export interface WishlistItem {
  id: string;
  name: string;
  estimatedCost: number;
  notes?: string;
  dateAdded: string;
}

export interface InventoryTransfer {
  id: string;
  productId: string;
  productName: string;
  quantity: number;
  sourceStoreCode: string;
  destStoreCode: string;
  date: string;
}

export interface VaultDocument {
  id: string;
  name: string;
  category: string;
  dateAdded: string;
  fileContent: string; // base64
  fileSize: number; // in KB
}

export interface BusinessChallenge {
  id: string;
  title: string;
  description: string;
  target: number;
  current: number;
  rewardCoins: number;
  completed: boolean;
  expiryDate: string;
}

export interface ManagerSettings {
  /**
   * How long a worker's own phone stays open before it asks for the PIN
   * again. Workers cannot open Settings, so the owner chooses it here and
   * the cloud carries it to their phones (staff_shop_view). Unset: 1 hour.
   */
  workerLockTimer?: '1h' | '4h' | '8h' | '12h' | 'never';
  /*
   * Optional, because that is how every reader already treats it: Mascot and
   * mascot-store-signal ask `enabled !== false` and StoreAccess writes
   * `enabled ?? true`, all meaning "on unless switched off". Declaring it
   * required made `store.managerSettings || {}` an error, and since the
   * receipt screens build every update by spreading that, one lie in the type
   * produced sixty-odd complaints across files that were behaving correctly.
   */
  enabled?: boolean;
  ownerPassword?: string;          // Owner login password, checked on role switch and backup export
  // Account recovery. StoreAccess writes all four when a store is secured and
  // Settings reads them back; none of them were declared, so the recovery
  // flow type-checked only by accident.
  recoveryEmail?: string;
  recoveryPhone?: string;
  recoveryQuestion?: string;
  recoveryAnswer?: string;         // stored lowercased for comparison
  wholesalePricingEnabled?: boolean;
  // Written by the Settings and Marketplace toggles. Nothing reads either one
  // to decide a price, so both switches currently persist and change nothing;
  // declared so a future consumer is type-checked rather than guessing.
  retailPricingEnabled?: boolean;
  // Whether a chime plays when a customer order arrives. See the note in
  // Index.tsx where it is honoured: this and marketplaceSettings.alertSound
  // are two switches for one behaviour, and only one of them used to count.
  orderAlertSoundsEnabled?: boolean;
  /**
   * What happens when a worker records an expense. Absent means 'approval':
   * a new shop asks the owner first, and money leaves the books only once the
   * owner has agreed.
   */
  staffExpenseApproval?: 'approval' | 'immediate';
  /**
   * Under 'approval', a worker's expense up to this amount goes straight in.
   * Absent or 0 means every one waits for the owner.
   */
  staffExpenseFreeLimit?: number;
  backorderSellingEnabled?: boolean; // when on, sales can go through even at 0 stock; the shortfall is tracked as backorderedQty on the product. Toggling this requires ownerPassword.
  emergencyRecoveryKey?: string;   // Used to encrypt/decrypt offline backup exports
  lastAutoRestockDraftDate?: string; // Last time the weekly auto restock draft notification was generated
  /*
   * Every flag from here down is optional, because that is already how all of
   * them are read: `settings.voiceFeatures ?? true`, or `?? false` for the
   * ones that default off. Nothing assumes one is present - the point of the
   * `??` is that a shop which never opened Settings still behaves sensibly.
   * Declaring them required only broke the places that merge one settings
   * object into another, which were correct.
   */
  revenueForecasts?: boolean;
  profitForecasts?: boolean;
  inventoryForecasts?: boolean;
  expenseAnalysis?: boolean;
  smartPricing?: boolean;
  productSuggestions?: boolean;
  savingsPlanner?: boolean;
  voiceFeatures?: boolean;
  autoVoiceListen?: boolean;
  weeklyRecap?: boolean;
  autoPrintReceipt?: boolean;
  customerRequests?: boolean;
  businessAdvice?: boolean;
  /*
   * Kept on the type, gone from the screen: shops already have these saved,
   * and nothing reads them or offers them any more. See the note where they
   * used to be in Settings.
   */
  businessExpansion?: boolean;
  businessQuestions?: boolean;
  defaultMargin?: number;
  autoSuggestPrices?: boolean;
  autoApplyPrices?: boolean;
  autoApplyMaxChangeAmount?: number; // ₦ safety cap — a suggested price change bigger than this always needs a manual Accept instead of auto-applying
  showProductProfit?: boolean;
  // Inventory
  criticalStockThreshold?: number;
  restockSuggestions?: boolean;
  inventoryAlerts?: boolean;
  // Notifications
  notifyInsights?: boolean;
  notifyRecommendations?: boolean;
  notifyAlerts?: boolean;
  notifyWeeklyRecap?: boolean;
  notifyMonthlyReports?: boolean;
  notifySavingsReminders?: boolean;
  notifyCustomerRequests?: boolean;
  notifyLowStock?: boolean;
  /** Owner phone alerts, each off until switched on. See lib/phone-alerts. */
  phoneAlerts?: Partial<Record<PhoneAlertKey, boolean>>;
  /** Fixed extra charge for an emergency (rush) laundry job. Unset or 0: no Emergency switch at intake. */
  emergencyFee?: number;
  // Appearance
  mascotAnimations?: boolean;
  numericAnimations?: boolean;
  reduceMotion?: boolean;
  compactMode?: boolean;
  // Security
  biometricLock?: boolean;
  pinLock?: boolean;
  // Graph settings
  graphInterval?: 10 | 30 | 60;
  autoBackupsEnabled?: boolean;
  // Discounts
  autoDiscountEnabled?: boolean;
  autoDiscountType?: 'percentage' | 'flat';
  autoDiscountValue?: number;
  autoDiscountMinSubtotal?: number;
  autoDiscountMaxSubtotal?: number;
  // Receipts Customization Settings
  receiptLogoEnabled?: boolean;
  receiptStoreName?: string;
  receiptPhone?: string;
  receiptAddress?: string;
  receiptFooterMessage?: string;
  /** Up to 3 short lines the owner writes; printed only while showReceiptTerms is on. */
  receiptTerms?: string;
  showReceiptTerms?: boolean;
  receiptWidth?: '58mm' | '80mm' | 'standard';
  receiptCurrency?: string;
  receiptWebsite?: string;
  receiptQrCode?: string;
  receiptWhatsApp?: string;
  // Receipt printing transport: 'system' opens the browser print dialog
  // (works everywhere, good for A4/PDF/WiFi printers). 'bluetooth' sends
  // ESC/POS bytes directly to a paired Bluetooth thermal printer (Chrome/
  // Edge on Android or desktop only — not supported on iOS/Safari).
  printMethod?: 'system' | 'bluetooth';
  savedBluetoothPrinterName?: string;
  // Weather
  weatherImpactEnabled?: boolean;
  voiceGender?: 'male' | 'female' | 'young-male';
  // Default Restock Configs
  defaultPurchaseQty?: number;
  defaultRestockQty?: number;
  restockFrequency?: 'daily' | 'weekly' | 'monthly';
  minStockThreshold?: number;
  autoSuggestRestock?: boolean;
  multiDeviceSync?: boolean;
}

export const DEFAULT_MANAGER_SETTINGS: ManagerSettings = {
  enabled: true,
  voiceGender: 'young-male',
  backorderSellingEnabled: false,
  revenueForecasts: true,
  profitForecasts: true,
  inventoryForecasts: true,
  expenseAnalysis: true,
  smartPricing: true,
  productSuggestions: true,
  savingsPlanner: true,
  voiceFeatures: true,
  autoVoiceListen: false,
  weeklyRecap: true,
  autoPrintReceipt: false,
  customerRequests: true,
  businessAdvice: true,
  businessExpansion: true,
  businessQuestions: true,
  defaultMargin: 30,
  autoSuggestPrices: true,
  autoApplyPrices: false,
  autoApplyMaxChangeAmount: 200,
  showProductProfit: true,
  criticalStockThreshold: 2,
  restockSuggestions: true,
  inventoryAlerts: true,
  notifyInsights: true,
  notifyRecommendations: true,
  notifyAlerts: true,
  notifyWeeklyRecap: true,
  notifyMonthlyReports: false,
  notifySavingsReminders: true,
  notifyCustomerRequests: true,
  notifyLowStock: true,
  mascotAnimations: true,
  numericAnimations: true,
  reduceMotion: false,
  compactMode: false,
  biometricLock: false,
  pinLock: false,
  graphInterval: 30,
  autoBackupsEnabled: true,
  autoDiscountEnabled: false,
  autoDiscountType: 'flat',
  autoDiscountValue: 0,
  autoDiscountMinSubtotal: 0,
  autoDiscountMaxSubtotal: 0,
  receiptLogoEnabled: true,
  receiptStoreName: '',
  receiptPhone: '',
  receiptAddress: '',
  receiptFooterMessage: 'Thank you for your patronage! 🙏',
  receiptWidth: '58mm',
  receiptCurrency: '₦',
  receiptWebsite: '',
  receiptQrCode: '',
  receiptWhatsApp: '',
  weatherImpactEnabled: true,
  defaultPurchaseQty: 10,
  defaultRestockQty: 50,
  restockFrequency: 'weekly',
  minStockThreshold: 5,
  autoSuggestRestock: true,
};

export interface PrintedReceipt {
  id: string;
  receiptNumber: string;
  date: string;
  items: { productName: string; quantity: number; unitPrice: number; total: number }[];
  customerName?: string;
  paymentStatus: 'paid' | 'pending' | 'debt_payment';
  amount: number;
  balance: number;
  printerUsed?: string;
}

export interface PlannedRestock {
  id: string;
  productId: string;
  productName: string;
  quantity: number;
  costPrice: number;
  funding: 'balance' | 'new_money';
  date: string;
}

export interface LearnedProduct {
  id: string;
  name: string;
  purchaseUnit: string;        // e.g., 'Carton', 'Roll', 'Pack'
  sellingUnit: string;         // e.g., 'Bottle', 'Sachet', 'Pack'
  unitsPerPurchase: number;    // e.g., 24
  suggestedSellingPrice: number;
  markup: number;              // percentage markup (e.g., 20)
  lastPurchasePrice: number;
  averagePurchasePrice: number;
  dateLearned: string;         // ISO timestamp
  aliasUsed?: string;          // e.g. 'Big Coke'
  supplier?: string;           // e.g. 'Alhaji & Sons'
  officialName?: string;       // e.g. 'Coca-Cola PET 50cl'
  parsedFraction?: 'half_carton' | 'half_pack' | 'half_roll';
}

export interface SimilarProductReview {
  id1: string;
  id2: string;
  name1: string;
  name2: string;
  decision: 'merged' | 'separate' | 'renamed';
  reviewedAt: string;
}

export interface StreakReward {
  day: number;
  itemId: string;
  wonAt: string;
}

export interface StreakData {
  count: number;
  longestCount: number;
  lastOpenDate: string; // YYYY-MM-DD, local
  claimedMilestones: number[];
  rewards: StreakReward[];
  pendingReveal?: StreakReward | null; // set the moment a milestone is hit, cleared once the UI shows it
  freezesAvailable?: number;      // 0 or 1 — one free freeze granted per calendar month
  freezeGrantedMonth?: string;    // YYYY-MM of the last month a freeze was granted, prevents double-granting
  freezesUsedDates?: string[];    // YYYY-MM-DD dates a freeze was consumed, for history/debugging
  freezeConsumedToday?: boolean;  // transient — true right after a freeze saves the streak, UI shows Flow's line then it's cleared
  openedDates?: string[];         // YYYY-MM-DD, last ~14 days the store was opened — powers the week-log dropdown
}

export interface PurchaseOrderRecord {
  id: string;
  supplierName?: string;
  items: { productId: string; name: string; qty: number; costPrice: number }[];
  totalCost: number;
  status: 'draft' | 'ordered' | 'received' | 'cancelled';
  source: 'manual' | 'auto_fix' | 'smart_budget'; // manual = hand-picked; the other two = Flow chose the quantities
  createdAt: string;
  importCode: string;      // short code shared with self/staff to import this exact list into stock later
  imported?: boolean;      // true once the code has been redeemed — prevents duplicate imports
  importedAt?: string;
}

export interface StoreData {
  id?: string;               // Supabase 'stores' table row id (UUID) — used for cloud sync, realtime channel scoping, and Edge Function calls. Not to be confused with storeId below.
  storeId?: string;          // Permanent immutable ID — never changes; generated once at store creation
  qrDesignVersion?: number;  // Permanent QR code design version
  purchaseOrders?: PurchaseOrderRecord[]; // Local-first list — this is the source of truth for the Purchase Orders UI; also best-effort mirrored to the cloud purchase_orders table for cross-device visibility.
  streak?: StreakData;
  learnedProducts?: LearnedProduct[];
  dismissedSimilarPairs?: string[];
  similarProductReviews?: SimilarProductReview[];
  storeName: string;
  accessCode: string;
  uiMode?: 'simple' | 'full'; // Simple Mode: big-mic single-sale home. Defaults to 'simple' for new stores.
  simpleOnboarding?: {
    complete: boolean;
    topProductIds?: string[]; // products the owner named during Top 5 Products Setup
  };
  simpleModeSettings?: {
    skipCostPricePrompt?: boolean; // "Don't ask again" from the Cost Price Prompt (Simple Mode)
  };
  category?: StoreCategory;
  retailType?: string;
  /*
   * The canonical trade key, and the one resolveBusinessType reads first.
   *
   * It was never declared, so all ten places that read it did so through
   * `(store as any).businessType` - the field that decides which trade a shop
   * is, and which screens it gets, was invisible to the compiler. Typed as a
   * string rather than the union because that union is derived from
   * BUSINESS_TEMPLATES, which imports this file; the valid values are the keys
   * of BUSINESS_TEMPLATES and normalizeType is what enforces them.
   */
  businessType?: string;
  storeType?: StoreType; // what kind of store this is for the customer app — provision, laundry, gas filling, etc. Editable anytime.
  loyaltySettings?: {
    enabled: boolean;
    earnPerHundred: number; // points earned per ₦100 spent on a Completed order, default 1
    redeemThreshold: number; // points needed to redeem, default 100
    redeemValueNaira: number; // ₦ discount for redeeming redeemThreshold points, default 500
  };
  products: Product[];
  sales: Sale[];
  restocks?: Restock[];
  /** Soap, starch, diesel - what a service shop uses up. */
  supplies?: SupplyItem[];
  plannedRestocks?: PlannedRestock[];
  expenses?: Expense[];
  recurringBills?: RecurringBill[];
  scanEvents?: ScanEvent[];
  trash?: TrashItem[];
  investments?: Investment[];
  games?: GameService[];
  gameSessions?: GameSession[];
  customerRequests?: CustomerRequest[];
  savingsGoal?: SavingsGoal; // kept in sync as savingsGoals[0] for older code that still reads a single goal — see getSavingsGoals() in store-data.ts
  savingsGoals?: SavingsGoal[]; // the real source of truth once multi-goal support is in use
  salesTarget?: SalesTarget;
  milestonesReached?: string[]; // ids already celebrated, so the popup never repeats
  /** The same ids with the moment they were hit, so the dashboard can keep
   *  wearing a big win for a few days after the popup has gone. */
  milestoneLog?: { id: string; at: string }[];
  autoPriceLog?: AutoPriceEvent[]; // history of Auto-Apply price changes, so the owner can see and undo them
  managerSettings?: ManagerSettings;
  pendingPayments?: PendingPayment[];
  flowNotifications?: FlowNotification[];
  memoryArchive?: MemoryEntry[];
  printedReceipts?: PrintedReceipt[];
  createdAt: string;
  profile?: StoreProfile;
  coins?: number;
  lastDailyClaim?: string;
  marketplaceListings?: any[];
  marketplaceSettings?: any;
  registeredSuppliers?: any[];
  
  // Feature expansion variables
  inventoryMovements?: InventoryMovement[];
  customers?: Customer[];
  laundryEquipment?: LaundryEquipment[];
  suppliers?: Supplier[];
  goals?: BusinessGoal[];
  memoryTimeline?: MemoryEvent[];
  diaryEntries?: DiaryEntry[];
  staffMembers?: StaffMember[];
  /** People who left. Kept for their history; they cannot sign in and are never reminded about. No PIN is kept. */
  pastStaff?: StaffMember[];
  shifts?: Shift[];
  cashSessions?: CashSession[];
  lostSales?: LostSale[];
  wishlist?: WishlistItem[];
  documents?: VaultDocument[];
  challenges?: BusinessChallenge[];
  /** Signed shop audits, newest first. See ShopAudit. */
  shopAudits?: ShopAudit[];
  stockCountAudits?: { id: string; date: string; expected: number; actual: number; variance: number; product: string }[];
  // Set when the merchant taps "I understand" on a shrinkage notification.
  // It travels with the store because the push sender runs on the server and
  // cannot see the device's own record of having acknowledged it.
  stockLossAcknowledgedSignature?: string;
  /**
   * What kind of business this is and what it offers.
   *
   * Read in the services catalogue, the laundry pricing setup, the service
   * order controls and the storefront, all of them casting through `as any`
   * to get at it, which is what an undeclared field forces a caller to do —
   * and `as any` silences the next mistake as well as this one.
   */
  businessTemplate?: {
    type?: string;
    name?: string;
    icon?: string;
    /** e.g. ['services'] — which parts of the app this shop uses. */
    modes?: string[];
    offerings?: any[];
    laundryPricing?: any;
  };
  transfers?: InventoryTransfer[];
  activityLogs?: ActivityLog[];
  communicationHistory?: CommunicationMessage[];
  loans?: Loan[];
  withdrawals?: Withdrawal[];
  balanceAdjustments?: BalanceAdjustment[];
  cashBalance?: number;
  bankBalance?: number;
  walletBalance?: number;
  otherAssets?: number;
  /** Work claimed by per-piece workers. See piece-work. */
  pieceWork?: PieceWorkEntry[];
  /** Anonymous counts already assigned to other ironers on a worker device. */
  ironingClaims?: Pick<PieceWorkEntry, 'clientRef' | 'garmentType' | 'quantity'>[];
  /** What has actually been handed over to those workers. */
  workerPayments?: WorkerPayment[];
  /**
   * Customer payments workers took on their own phones that this shop has
   * already booked, by id, so one arriving twice is booked once. The newest
   * few hundred only: each arrives once, and only near the last collection.
   */
  appliedStaffPayments?: string[];
  /** Bundles the owner was already told were charged under the price list. The newest two hundred. */
  priceCutsNoticed?: string[];
  /** Service changes on bundles the owner was already told about, as `clientRef@at`. The newest two hundred. */
  serviceChangesNoticed?: string[];
  /** Expenses workers reported, waiting or decided. See StaffExpenseRequest. */
  staffExpenseRequests?: StaffExpenseRequest[];
  /** Managers' service and price changes, waiting for the owner. */
  serviceChangeRequests?: ServiceChangeRequest[];
  /**
   * Set only on a worker's own phone: this is the slim copy of a shop the
   * cloud gave them, not a shop of their own. See staff-session.
   */
  staffDevice?: { requestId: string; storeRef: string; staffId: string };
  liabilities?: number;
}

export interface CommunicationMessage {
  id: string;
  recipientType: 'customer' | 'supplier' | 'employee' | 'custom';
  recipientName: string;
  recipientPhone: string;
  messageText: string;
  timestamp: string;
  status: 'sent' | 'pending';
  templateType?: string;
}


export type TabId =
  | 'dashboard' | 'inventory' | 'sales' | 'history' | 'expenses' | 'settings' | 'roi' | 'manager' | 'pending' | 'marketplace' | 'orders'
  | 'games-dashboard' | 'games-history' | 'games-analytics' | 'games-settings' | 'qr-hub'
  | 'customers' | 'suppliers' | 'goals' | 'diary' | 'documents' | 'academy' | 'achievements' | 'wishlist' | 'staff' | 'cash-drawer' | 'activity-log' | 'communication-center'
  | 'finance' | 'reports' | 'profile' | 'more' | 'shop-audit'
  // The laundry intake screen. It was reached by casting a string through
  // `as TabId`, so it was never in this union and never in RENDERABLE_TABS —
  // which meant the Intake tab drew "That screen isn't available" underneath
  // the working screen.
  | 'laundry-records';
