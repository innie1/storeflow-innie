import DateField from '@/components/DateField';
import { commitCheckout } from '@/lib/committed-checkout';
import { money, salePrice, packSize, stockBase } from '@/lib/inventory-sale-math';
import { useMemo, useState, useEffect, useRef } from 'react';
import { shopMemoryKey, recallDraft, rememberDraft, forgetDraft } from '@/lib/screen-memory';
import CustomerSuggestions from '@/components/CustomerSuggestions';
import { knownCustomers } from '@/lib/customer-directory';
import { StoreData, Sale, PaymentMethod, ManagerSettings, Product } from '@/types/store';
import { getTopSellers, findProductByBarcode, recordLostSale, logScanEvent } from '@/lib/store-data';
import { checkNewMilestone, markMilestoneReached, MilestoneDef } from '@/lib/milestones';
import MilestoneCelebration from '@/components/MilestoneCelebration';
import { showToast } from '@/components/Toast';
import ContactPickButton from '@/components/ContactPickButton';
import { playSoldSound, playQuickAddSound } from '@/lib/sound-effects';
import SaleReceipt from '@/components/SaleReceipt';
import BarcodeScanner from '@/components/BarcodeScanner';
import { printReceipt, receiptTerms } from '@/lib/print-engine';
import { getSmartDiscounts } from '@/lib/manager-intel';
import { receiptTradeLine } from '@/lib/business-runtime';
import {
  Search,
  SlidersHorizontal,
  Zap,
  Plus,
  ArrowUp,
  User,
  BarChart3,
  QrCode,
  AlertTriangle,
  ChevronDown,
  Package,
  Box,
  NotebookPen,
  ShoppingCart,
  Lock,
  Star,
  Flame
} from 'lucide-react';
import { startOfDay, startOfWeek, startOfMonth, startOfYear } from 'date-fns';
import ScrollLock from '@/components/ScrollLock';

type SalesCardPeriod = 'today' | 'week' | 'month' | 'year' | 'lifetime';

const SALES_CARD_PERIODS: { id: SalesCardPeriod; label: string; prefix: string }[] = [
  { id: 'today', label: 'Today', prefix: "Today's" },
  { id: 'week', label: 'This Week', prefix: "This Week's" },
  { id: 'month', label: 'This Month', prefix: "This Month's" },
  { id: 'year', label: 'This Year', prefix: "This Year's" },
  { id: 'lifetime', label: 'Lifetime', prefix: 'Lifetime' },
];

function salesCardPeriodStart(period: SalesCardPeriod): number | null {
  const now = new Date();
  switch (period) {
    case 'today': return startOfDay(now).getTime();
    case 'week': return startOfWeek(now).getTime();
    case 'month': return startOfMonth(now).getTime();
    case 'year': return startOfYear(now).getTime();
    case 'lifetime': return null;
  }
}

interface CartItem {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  costPrice: number;
  saleType: 'carton' | 'single';
}

interface SalesProps {
  store: StoreData;
  onUpdate: (store: StoreData) => void;
  managerSettings?: ManagerSettings;
  isActive?: boolean;
  currentUser?: any;
}

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export default function Sales({ store, onUpdate, managerSettings, isActive = true, currentUser }: SalesProps) {
  const [selectedDetailProduct, setSelectedDetailProduct] = useState<Product | null>(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [lastSales, setLastSales] = useState<Sale[] | null>(null);
  const [activeMilestone, setActiveMilestone] = useState<MilestoneDef | null>(null);
  const [pendingSaleMode, setPendingSaleMode] = useState<'wholesale' | 'retail' | null>(null);
  const [saleModeCodeInput, setSaleModeCodeInput] = useState('');
  const [scanning, setScanning] = useState(false);
  /*
   * The cart survives a trip to another screen, per shop.
   *
   * Only the screen being looked at is mounted, so this screen is gone the
   * moment somebody taps Inventory to check what is left of an item mid-sale -
   * and a cart with six things counted into it would have gone with it. It is
   * kept against the shop it was built in and nowhere else: carrying it into
   * another shop on the same phone would put one shop's goods into another
   * shop's sale. It is cleared the moment the sale is recorded.
   */
  const shopKey = shopMemoryKey(store);
  const [cart, setCart] = useState<CartItem[]>(() => recallDraft<CartItem[]>(shopKey, 'sales-cart') || []);

  useEffect(() => {
    if (cart.length === 0) forgetDraft(shopKey, 'sales-cart');
    else rememberDraft(shopKey, 'sales-cart', cart);
  }, [cart, shopKey]);
  const [globalSaleMode, setGlobalSaleMode] = useState<'wholesale' | 'retail'>(() => (localStorage.getItem('storeflow_sale_mode') as 'wholesale' | 'retail') || 'retail');
  const [selectedSaleTypes, setSelectedSaleTypes] = useState<Record<string, 'carton' | 'single'>>({});
  /** Whether anything here is sold both by the carton and by the piece - the only thing the Wholesale/Retail switch changes. */
  const hasCartonPieceProducts = useMemo(
    () => (store.products || []).some(product => product.isCartonSingleEnabled && !product.discontinued),
    [store.products],
  );
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [customQtyFor, setCustomQtyFor] = useState<string | null>(null);
  const [customQty, setCustomQty] = useState('1');
  const [filterLowStock, setFilterLowStock] = useState(false);

  const [showLostSaleModal, setShowLostSaleModal] = useState(false);
  const [lostSaleName, setLostSaleName] = useState('');
  const [lostSaleQty, setLostSaleQty] = useState('1');
  const [variantPickerProduct, setVariantPickerProduct] = useState<Product | null>(null);
  const [notFoundBarcode, setNotFoundBarcode] = useState<string | null>(null);

  // checkout form
  const [discount, setDiscount] = useState('');
  const [discountManuallyEdited, setDiscountManuallyEdited] = useState(false);
  const [paidAmount, setPaidAmount] = useState('');
  const [paidAmountManuallyEdited, setPaidAmountManuallyEdited] = useState(false);
  const [method, setMethod] = useState<PaymentMethod>(() => {
    return (localStorage.getItem('storeflow_last_payment_method') as PaymentMethod) || 'transfer';
  });
  const [saveAs, setSaveAs] = useState<'paid' | 'pending'>('paid');

  useEffect(() => {
    localStorage.setItem('storeflow_last_payment_method', method);
  }, [method]);
  const [customerOpen, setCustomerOpen] = useState(false);
  /*
   * Everyone the shop has named, not only the customer book.
   *
   * A credit sale is the one place a name absolutely must match somebody who
   * already exists - the debt is filed under whatever is typed - and the book
   * is only a part of who the shop knows.
   */
  const directory = useMemo(() => knownCustomers(store), [store]);
  const [customerName, setCustomerName] = useState('');
  // Owner only: the day it was really sold, for sales written on paper while the phone was off.
  const [soldOn, setSoldOn] = useState('');
  const [customerId, setCustomerId] = useState<string | undefined>();
  const [mixedCash, setMixedCash] = useState('');
  const confirming = useRef(false);
  const [pickedCustomer, setPickedCustomer] = useState(false);
  /* Only once the field is touched: the recent few would otherwise sit over
     the due date and notes the moment the credit panel opened. */
  const [nameFocused, setNameFocused] = useState(false);
  const [customerPhone, setCustomerPhone] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [customerNote, setCustomerNote] = useState('');

  const [salesCardPeriod, setSalesCardPeriod] = useState<SalesCardPeriod>('today');
  const [salesCardPeriodMenuOpen, setSalesCardPeriodMenuOpen] = useState(false);
  const periodSales = useMemo(() => {
    const start = salesCardPeriodStart(salesCardPeriod);
    return start === null ? store.sales : store.sales.filter(s => new Date(s.date).getTime() >= start);
  }, [store.sales, salesCardPeriod]);
  const periodRevenue = periodSales.reduce((s, x) => s + x.total, 0);
  const periodProfit = periodSales.reduce((s, x) => s + x.profit, 0);
  const periodCount = periodSales.length;

  const categories = useMemo(() => {
    const set = new Set<string>();
    store.products.forEach(p => p.category && set.add(p.category));
    return ['All', ...Array.from(set)];
  }, [store.products]);

  const topSellerIds = useMemo(() => {
    const ids = new Set<string>();
    getTopSellers(store, 100).forEach(t => {
      const p = store.products.find(p => p.name === t.name);
      if (p) ids.add(p.id);
    });
    return ids;
  }, [store]);

  // Fast-selling = sold in last 7 days
  const fastSellingIds = useMemo(() => {
    const cutoff = Date.now() - 7 * 86400000;
    const ids = new Set<string>();
    store.sales.forEach(s => { if (new Date(s.date).getTime() > cutoff) ids.add(s.productId); });
    return ids;
  }, [store.sales]);

  const getAvailableQty = (productId: string) => {
    const product = store.products.find(p => p.id === productId);
    if (!product) return 0;
    const inCart = cart.filter(c => c.productId === productId).reduce((s, c) => {
      if (c.saleType === 'single' && product.isCartonSingleEnabled && product.singlesPerCarton) {
        return s + (c.quantity / product.singlesPerCarton);
      }
      return s + c.quantity;
    }, 0);
    return stockBase(product) / packSize(product) - inCart;
  };

  const getStockDisplay = (p: Product) => {
    const avail = getAvailableQty(p.id);
    if (p.isCartonSingleEnabled && p.singlesPerCarton) {
      const cartons = Math.floor(avail);
      const singles = Math.round((avail - cartons) * p.singlesPerCarton);
      const totalSingles = Math.round(avail * p.singlesPerCarton);
      if (cartons > 0 && singles > 0) {
        return `${cartons} ctn & ${singles} pcs left (${totalSingles} total pcs)`;
      } else if (cartons > 0) {
        return `${cartons} ctn left (${totalSingles} pcs)`;
      } else {
        return `${singles} pcs left`;
      }
    }
    return `${avail} left`;
  };

  const visibleProducts = useMemo(() => {
    const sorted = store.products.filter(p => !p.discontinued)
      .filter(p => p.quantity > 0 || store.managerSettings?.backorderSellingEnabled)
      .sort((a, b) => {
        const aTop = topSellerIds.has(a.id) ? 0 : 1;
        const bTop = topSellerIds.has(b.id) ? 0 : 1;
        return aTop - bTop || a.name.localeCompare(b.name);
      });
    return sorted.filter(p => {
      const matchCat = category === 'All' || p.category === category;
      const q = search.toLowerCase().trim();
      const matchSearch = !q || p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q);
      const matchLow = !filterLowStock || p.quantity <= 3;
      return matchCat && matchSearch && matchLow;
    });
  }, [store.products, store.managerSettings?.backorderSellingEnabled, topSellerIds, category, search, filterLowStock]);

  const addToCart = (productId: string, qty: number, explicitSaleType?: 'carton' | 'single') => {
    const product = store.products.find(p => p.id === productId);
    if (!product) return false;

    let saleType: 'carton' | 'single' = 'carton';
    if (product.isCartonSingleEnabled) {
      if (explicitSaleType) {
        saleType = explicitSaleType;
      } else {
        saleType = selectedSaleTypes[productId] || (globalSaleMode === 'retail' ? 'single' : 'carton');
      }
    }

    let cartonEquivalent = qty;
    if (saleType === 'single' && product.isCartonSingleEnabled && product.singlesPerCarton) {
      cartonEquivalent = qty / product.singlesPerCarton;
    }

    if (!store.managerSettings?.backorderSellingEnabled && cartonEquivalent > getAvailableQty(productId) + 1e-8) {
      showToast('Not enough stock', 'error');
      return false;
    }

    const idx = cart.findIndex(c => c.productId === productId && c.saleType === saleType);
    if (idx >= 0) {
      const updated = [...cart];
      updated[idx] = { ...updated[idx], quantity: updated[idx].quantity + qty };
      setCart(updated);
    } else {
      const unitPrice = salePrice(product, saleType);

      const costPrice = saleType === 'single' && product.singlesPerCarton
        ? product.costPrice / product.singlesPerCarton
        : product.costPrice;

      setCart([...cart, {
        productId,
        productName: product.name,
        quantity: qty,
        unitPrice,
        costPrice,
        saleType,
      }]);
    }
    playQuickAddSound();
    return true;
  };

  const handleQuickAdd = (productId: string) => {
    const product = store.products.find(p => p.id === productId);
    if (!product) return;
    const saleType = (product.isCartonSingleEnabled && (selectedSaleTypes[productId] || (globalSaleMode === 'retail' ? 'single' : 'carton'))) || 'carton';
    let minDeduction = 1;
    if (saleType === 'single' && product.singlesPerCarton) {
      minDeduction = 1 / product.singlesPerCarton;
    }
    if (!store.managerSettings?.backorderSellingEnabled && getAvailableQty(productId) + 1e-8 < minDeduction) return showToast('Out of stock', 'error');
    addToCart(productId, 1, saleType as 'carton' | 'single');
  };

  // ⚡ Instant Sell — bypass cart, jump straight to checkout with 1 unit
  const handleInstantSell = (productId: string) => {
    const product = store.products.find(p => p.id === productId);
    if (!product) return;
    const saleType = (product.isCartonSingleEnabled && (selectedSaleTypes[productId] || (globalSaleMode === 'retail' ? 'single' : 'carton'))) || 'carton';
    let minDeduction = 1;
    if (saleType === 'single' && product.singlesPerCarton) {
      minDeduction = 1 / product.singlesPerCarton;
    }
    if (!store.managerSettings?.backorderSellingEnabled && product.quantity + 1e-8 < minDeduction) return showToast('Out of stock', 'error');

    let unitPrice = salePrice(product, saleType);
    let costPrice = product.costPrice;
    if (saleType === 'single') {
      const singles = product.singlesPerCarton || 1;
      unitPrice = salePrice(product, saleType);
      costPrice = product.costPrice / singles;
    }

    setCart([{
      productId,
      productName: product.name,
      quantity: 1,
      unitPrice,
      costPrice,
      saleType: saleType as 'carton' | 'single',
    }]);
    openCheckout(unitPrice);
  };

  const handleCustomAdd = () => {
    if (!customQtyFor) return;
    const qty = Number(customQty);
    if (isNaN(qty) || qty <= 0) return showToast('Invalid quantity', 'error');
    const product = store.products.find(p => p.id === customQtyFor);
    const saleType = (product && product.isCartonSingleEnabled && (selectedSaleTypes[customQtyFor] || (globalSaleMode === 'retail' ? 'single' : 'carton'))) || 'carton';
    addToCart(customQtyFor, qty, saleType as 'carton' | 'single');
    setCustomQtyFor(null); setCustomQty('1');
  };

  const changeCartQty = (i: number, delta: number) => {
    const item = cart[i]; if (!item) return;
    const next = item.quantity + delta;
    if (next <= 0) return setCart(cart.filter((_, idx) => idx !== i));
    const product = store.products.find(p => p.id === item.productId);
    if (product) {
      const otherInCartCartonEquiv = cart
        .filter((c, idx) => c.productId === item.productId && idx !== i)
        .reduce((s, c) => {
          if (c.saleType === 'single' && product.isCartonSingleEnabled && product.singlesPerCarton) {
            return s + (c.quantity / product.singlesPerCarton);
          }
          return s + c.quantity;
        }, 0);

      let nextCartonEquiv = next;
      if (item.saleType === 'single' && product.isCartonSingleEnabled && product.singlesPerCarton) {
        nextCartonEquiv = next / product.singlesPerCarton;
      }

      if (!store.managerSettings?.backorderSellingEnabled && nextCartonEquiv + otherInCartCartonEquiv > product.quantity + 1e-8) {
        return showToast('Not enough stock', 'error');
      }
    }
    const updated = [...cart]; updated[i] = { ...item, quantity: next }; setCart(updated);
  };

  const cartSubtotal = cart.reduce((s, c) => s + c.unitPrice * c.quantity, 0);
  const cartProfit = cart.reduce((s, c) => s + (c.unitPrice - c.costPrice) * c.quantity, 0);
  const cartCount = cart.reduce((s, c) => s + c.quantity, 0);
  const discountNum = Math.max(0, Number(discount) || 0);
  const total = Math.max(0, cartSubtotal - discountNum);
  /*
   * What was handed over, and what the shop keeps.
   *
   * A customer holding out 2,000 for 1,500 of goods is not paying 2,000; the
   * shop is paid 1,500 and hands 500 back. Only the first of those is money
   * the shop has taken, which is why `paidNum` is still capped at the total -
   * but the counter has to be told the 500, and somebody has to write it down.
   */
  const tendered = Math.max(0, Number(paidAmount) || 0);
  const paidNum = Math.min(total, tendered);
  const balance = Math.max(0, total - paidNum);
  const change = money(Math.max(0, tendered - total));

  const handleRecordLostSale = () => {
    if (!lostSaleName.trim() || Number(lostSaleQty) <= 0) {
      return showToast('Enter product name and quantity', 'error');
    }
    const updated = recordLostSale(store, lostSaleName.trim(), Number(lostSaleQty));
    onUpdate(updated);
    setShowLostSaleModal(false);
    setLostSaleName('');
    setLostSaleQty('1');
    showToast('✓ Lost sale recorded for Flow demand analysis');
  };

  const cartSmartDiscounts = useMemo(() => {
    const recs = getSmartDiscounts(store);
    return cart.map(item => {
      const rec = recs.find(r => r.productId === item.productId);
      if (rec) {
        const discountAmt = Math.round(item.unitPrice * item.quantity * (rec.suggestedDiscountPct / 100));
        return {
          productId: item.productId,
          productName: item.productName,
          suggestedPct: rec.suggestedDiscountPct,
          discountAmount: discountAmt,
          reason: `Clearance of slow-moving stock`
        };
      }
      return null;
    }).filter((r): r is NonNullable<typeof r> => r !== null);
  }, [cart, store]);

  const calculateAutoDiscount = (sub: number) => {
    if (!managerSettings?.autoDiscountEnabled) return 0;
    const minSub = managerSettings.autoDiscountMinSubtotal || 0;
    const maxSub = managerSettings.autoDiscountMaxSubtotal || 0;
    const isMinMet = !minSub || sub >= minSub;
    const isMaxMet = !maxSub || sub <= maxSub;
    
    if (isMinMet && isMaxMet) {
      if (managerSettings.autoDiscountType === 'percentage') {
        const val = managerSettings.autoDiscountValue || 0;
        return Math.round(sub * (val / 100));
      } else {
        return managerSettings.autoDiscountValue || 0;
      }
    }
    return 0;
  };

  // Recalculate automatic discount when subtotal changes (if not manually overridden)
  useEffect(() => {
    if (checkoutOpen && !discountManuallyEdited && managerSettings?.autoDiscountEnabled) {
      const amt = calculateAutoDiscount(cartSubtotal);
      setDiscount(amt > 0 ? String(amt) : '');
      if (!paidAmountManuallyEdited) {
        setPaidAmount(String(Math.max(0, cartSubtotal - amt)));
      }
    }
  }, [cartSubtotal, checkoutOpen, discountManuallyEdited, paidAmountManuallyEdited, managerSettings]);

  // Sync paidAmount with total price when total changes, if paidAmount was not manually edited
  useEffect(() => {
    if (checkoutOpen && !paidAmountManuallyEdited) {
      setPaidAmount(String(total));
    }
  }, [total, checkoutOpen, paidAmountManuallyEdited]);

  const openCheckout = (preset?: number) => {
    if (cart.length === 0 && !preset) return showToast('Cart is empty', 'error');
    setDiscountManuallyEdited(false);
    setPaidAmountManuallyEdited(false);
    
    const sub = preset ?? cart.reduce((s, c) => s + c.unitPrice * c.quantity, 0);
    const initialDiscount = calculateAutoDiscount(sub);
    
    setDiscount(initialDiscount > 0 ? String(initialDiscount) : '');
    setMethod((localStorage.getItem('storeflow_last_payment_method') as PaymentMethod) || 'transfer');
    setSaveAs('paid');
    setCustomerId(undefined); setMixedCash(''); confirming.current = false;
    setCustomerName(''); setCustomerPhone(''); setDueDate(''); setCustomerNote('');
    setPaidAmount(String(Math.max(0, sub - initialDiscount)));
    setCheckoutOpen(true);
  };

  const handleConfirm = async () => {
    if (cart.length === 0 || confirming.current) return;
    if (balance > 0 && saveAs === 'pending' && !customerName.trim()) {
      return showToast('Customer name is required for pending payment', 'error');
    }
    if (balance > 0 && saveAs === 'paid') {
      return showToast('Balance remains — switch to Pending Payment or top up the amount', 'error');
    }
    if (method === 'mixed' && !mixedCash.trim()) return showToast('Enter the cash portion, including 0 if all was paid to bank.', 'error');
    confirming.current = true;
    const result = await commitCheckout(store,
      cart.map(c => ({ productId: c.productId, quantity: c.quantity, saleType: c.saleType, expectedUnitPrice: c.unitPrice })),
      {
        paid: paidNum,
        tendered,
        method,
        discount: discountNum,
        allocation: method === 'mixed' ? { cash: Number(mixedCash), bank: money(Math.min(paidNum, total) - Number(mixedCash)) } : undefined,
        customerId,
        customerName: (saveAs === 'pending' || customerOpen) ? customerName.trim() || undefined : undefined,
        customerPhone: (saveAs === 'pending' || customerOpen) ? customerPhone.trim() || undefined : undefined,
        dueDate: saveAs === 'pending' && dueDate ? new Date(dueDate).toISOString() : undefined,
        customerNote: saveAs === 'pending' ? customerNote.trim() || undefined : undefined,
        actorName: currentUser?.name,
        actorRole: currentUser?.role,
        date: soldOn && soldOn !== localDay(new Date()) ? new Date(`${soldOn}T12:00:00`).toISOString() : undefined,
      });
    if (result.error) { confirming.current = false; return showToast(result.error, 'error'); }
    setSoldOn('');
    onUpdate(result.store);
    if (result.sales.length > 0) {
      playSoldSound();
      const newMilestone = checkNewMilestone(result.store);
      if (newMilestone) setActiveMilestone(newMilestone);
      setLastSales(result.sales);
      if (managerSettings?.autoPrintReceipt) {
        const receiptData = {
          storeName: store.storeName,
          storeType: receiptTradeLine(store),
          location: store.profile?.location,
          phone: store.profile?.phone,
          email: store.profile?.email,
          receiptNumber: result.sales[0].transactionId || result.sales[0].id,
          date: result.sales[0].date,
          items: result.sales.map(s => ({
            productName: s.productName,
            name: s.productName,
            quantity: s.quantity,
            unitPrice: s.unitPrice,
            total: s.total
          })),
          subtotal: result.subtotal,
          discount: result.discount,
          total: result.total,
          paid: result.paid,
          balance: result.balance,
          paymentMethod: method,
          cashierName: result.sales[0]?.recordedByName || undefined,
          footerMessage: managerSettings.receiptFooterMessage || 'Thank you for your patronage! 🙏',
          terms: receiptTerms(managerSettings),
          receiptCurrency: managerSettings.receiptCurrency || '₦',
        };
        printReceipt(receiptData, managerSettings.receiptWidth || '58mm', managerSettings.printMethod || 'system').catch(err => {
          console.error("Auto print failed:", err);
        });
      }
    }
    showToast(result.pendingSync ? 'Sale saved on this phone · waiting to sync'
      : result.pending ? `Saved as pending · balance ₦${result.pending.balance.toLocaleString()}` : `Sale complete — ₦${result.total.toLocaleString()}`);
    setCart([]); setCheckoutOpen(false);
  };

  const handleBarcodeDetected = (code: string) => {
    setScanning(false);
    
    // Support parsing product URLs from QR code
    let targetId = code;
    if (code.includes('/product/')) {
      const parts = code.split('/product/');
      targetId = parts[parts.length - 1];
    }

    const product = store.products.find(p => p.barcode === targetId || p.id === targetId);
    onUpdate(logScanEvent(store, {
      kind: 'barcode',
      purpose: 'checkout',
      productId: product?.id,
      productName: product?.name,
      matched: !!product,
    }));
    if (!product) {
      setNotFoundBarcode(targetId);
      return;
    }
    
    if (product.isCartonSingleEnabled) {
      // Show variant picker modal
      setVariantPickerProduct(product);
    } else {
      // Add directly
      if (getAvailableQty(product.id) < 1) return showToast(`${product.name} out of stock`, 'error');
      addToCart(product.id, 1);
      showToast(`✓ Added to cart: ${product.name}`);
    }
  };

  // auto switch to pending when balance > 0
  const onPaidChange = (v: string) => {
    setPaidAmount(v);
    setPaidAmountManuallyEdited(true);
    const p = Math.min(total, Math.max(0, Number(v) || 0));
    if (total - p > 0) setSaveAs('pending'); else setSaveAs('paid');
  };
  const balanceTone = balance === 0 ? 'text-success' : balance < total ? 'text-warning' : 'text-destructive';

  return (
    <div className="animate-fade-in w-full max-w-2xl mx-auto space-y-4 pb-28">
      {/* Today's Sales Summary Card - High-Fidelity Themed Gradient */}
      <div className="rounded-2xl p-4 bg-gradient-to-br from-yellow-500/10 via-card/95 to-card border border-yellow-500/20 shadow-card flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <div>
            <div className="relative inline-block">
              <button
                onClick={() => setSalesCardPeriodMenuOpen(v => !v)}
                className="flex items-center gap-1 text-[10px] font-display font-bold text-muted-foreground uppercase tracking-wider cursor-pointer"
              >
                {SALES_CARD_PERIODS.find(p => p.id === salesCardPeriod)!.prefix} Sales (Revenue)
                <ChevronDown className={`w-3 h-3 transition-transform ${salesCardPeriodMenuOpen ? 'rotate-180' : ''}`} />
              </button>
              {salesCardPeriodMenuOpen && (
                <><ScrollLock />
                  <div className="fixed inset-0 z-10" onClick={() => setSalesCardPeriodMenuOpen(false)} />
                  <div className="absolute left-0 top-full mt-1 z-20 bg-card border border-border rounded-xl shadow-lg py-1 min-w-[150px]">
                    {SALES_CARD_PERIODS.map(p => (
                      <button
                        key={p.id}
                        onClick={() => { setSalesCardPeriod(p.id); setSalesCardPeriodMenuOpen(false); }}
                        className={`w-full text-left px-3 py-2 text-xs font-display font-semibold cursor-pointer ${p.id === salesCardPeriod ? 'text-primary bg-primary/10' : 'text-foreground hover:bg-surface-2'}`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
            <h2 className="text-2xl font-display font-black text-yellow-500 mt-0.5">₦{periodRevenue.toLocaleString()}</h2>
          </div>
          <div className="w-11 h-11 rounded-xl border border-yellow-500/25 bg-yellow-500/10 flex items-center justify-center text-yellow-500">
            <BarChart3 className="w-5 h-5" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3.5">
          {/* Sales card */}
          <div className="bg-surface-2 border border-border/40 rounded-2xl p-3 flex items-center justify-between shadow-sm">
            <div>
              <p className="text-[11px] text-muted-foreground font-display font-semibold">Sales Count</p>
              <p className="text-lg font-display font-black text-foreground mt-0.5">{periodCount}</p>
            </div>
            <div className="w-7 h-7 rounded-full bg-yellow-500/10 border border-yellow-500/30 flex items-center justify-center text-yellow-500 shrink-0">
              <User className="w-4 h-4" />
            </div>
          </div>
          {/* Profit card */}
          <div className="bg-surface-2 border border-border/40 rounded-2xl p-3 flex items-center justify-between shadow-sm">
            <div>
              <p className="text-[11px] text-muted-foreground font-display font-semibold">Net Profit</p>
              <p className="text-lg font-display font-black text-emerald-400 mt-0.5">₦{periodProfit.toLocaleString()}</p>
            </div>
            <div className="w-7 h-7 rounded-full bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <ArrowUp className="w-4 h-4 stroke-[3]" />
            </div>
          </div>
        </div>
      </div>

      {/*
        Wholesale / Retail Global Toggle.

        It only changes the price of a product sold both by the carton and by
        the piece. For a shop with none of those it did nothing at all - yet
        sat at the top of the till, asked for the store code to change, and
        labelled every plain product "Carton". It is shown once there is a
        product it can act on.
      */}
      {hasCartonPieceProducts && (<>
      <div className="grid grid-cols-2 gap-1 bg-surface-2 p-1 rounded-xl border border-border/80 shadow-xs">
        <button
          onClick={() => {
            if (globalSaleMode === 'wholesale') return;
            setPendingSaleMode('wholesale');
            setSaleModeCodeInput('');
          }}
          className={`py-2 rounded-lg font-display font-bold text-xs transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-1.5 ${
            globalSaleMode === 'wholesale'
              ? 'bg-primary text-primary-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Package className="w-3.5 h-3.5" /> Wholesale Mode (Carton)
        </button>
        <button
          onClick={() => {
            if (globalSaleMode === 'retail') return;
            setPendingSaleMode('retail');
            setSaleModeCodeInput('');
          }}
          className={`py-2 rounded-lg font-display font-bold text-xs transition-all active:scale-[0.98] cursor-pointer flex items-center justify-center gap-1.5 ${
            globalSaleMode === 'retail'
              ? 'bg-primary text-primary-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <Box className="w-3.5 h-3.5" /> Retail Mode (Piece)
        </button>
      </div>

      {pendingSaleMode && (
        <div className="p-3 rounded-xl bg-warning/5 border border-warning/30 space-y-2">
          <p className="text-xs font-display font-bold">
            <AlertTriangle className="w-3.5 h-3.5 inline-block -mt-0.5 mr-1" />Switch to {pendingSaleMode === 'wholesale' ? 'Wholesale (carton pricing)' : 'Retail (piece pricing)'}?
          </p>
          <p className="text-[11px] text-muted-foreground">
            This changes what price everyone selling here charges by default. Enter your store code to confirm.
          </p>
          <input
            type="text"
            value={saleModeCodeInput}
            onChange={e => setSaleModeCodeInput(e.target.value)}
            placeholder="Store code"
            className="w-full p-2.5 rounded-lg bg-surface-2 border border-border text-sm focus:outline-none focus:border-primary"
            autoFocus
          />
          <div className="flex gap-2">
            <button
              onClick={() => { setPendingSaleMode(null); setSaleModeCodeInput(''); }}
              className="flex-1 py-2 rounded-lg text-xs font-display font-bold border border-border text-muted-foreground"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                if (saleModeCodeInput.trim().toUpperCase() !== store.accessCode.toUpperCase()) {
                  showToast('That store code is incorrect', 'error');
                  return;
                }
                setGlobalSaleMode(pendingSaleMode);
                setSelectedSaleTypes({});
                localStorage.setItem('storeflow_sale_mode', pendingSaleMode);
                showToast(pendingSaleMode === 'wholesale' ? '📦 Switched to Wholesale Mode (selling in cartons)' : '🧩 Switched to Retail Mode (selling in pieces)', 'info');
                setPendingSaleMode(null);
                setSaleModeCodeInput('');
              }}
              className="flex-1 py-2 rounded-lg text-xs font-display font-bold bg-warning text-black"
            >
              Confirm Switch
            </button>
          </div>
        </div>
      )}
      </>)}

      {/* Search and Filters */}
      <div className="relative flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-3.5 w-4 h-4 text-muted-foreground pointer-events-none" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search products..."
            className="w-full pl-10 pr-20 py-3 rounded-xl bg-surface-1 border border-border/40 text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary transition-all duration-300"
          />
          {/* Barcode scanner action inside search bar */}
          <button
            onClick={() => setScanning(true)}
            className="absolute right-10 top-3 text-muted-foreground hover:text-primary active:scale-90 transition-transform"
            title="Scan barcode"
            aria-label="Scan barcode"
          >
            <QrCode className="w-5 h-5" />
          </button>
          
          {/* Sliders filter action inside search bar */}
          <button
            onClick={() => {
              setFilterLowStock(prev => !prev);
              showToast(filterLowStock ? "Showing all products" : "Filtering low stock products");
            }}
            className={`absolute right-3.5 top-3.5 active:scale-90 transition-transform ${
              filterLowStock ? 'text-primary' : 'text-muted-foreground hover:text-foreground'
            }`}
            title="Filter low stock"
            aria-label="Filter low stock"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>
      </div>
      {/* Log Lost Sale quick link */}
      <div className="flex justify-between items-center text-left">
        <p className="text-xs text-muted-foreground">Tap Sell to sell, + to add to cart</p>
        <button
          onClick={() => {
            setLostSaleName('');
            setLostSaleQty('1');
            setShowLostSaleModal(true);
          }}
          className="px-3 py-1.5 rounded-lg bg-surface-2 border border-border text-[10px] text-muted-foreground hover:text-foreground font-display font-bold transition-colors flex items-center gap-1 shrink-0"
        >
          <NotebookPen className="w-3.5 h-3.5" /> Log Lost Sale
        </button>
      </div>

      {search && visibleProducts.length === 0 && (
        <div className="rounded-2xl p-6 bg-destructive/5 border border-destructive/20 text-center space-y-3">
          <p className="text-sm text-muted-foreground font-display font-medium">No products found matching "{search}"</p>
          <p className="text-xs text-muted-foreground max-w-md mx-auto">
            Did a customer ask for an out-of-stock or unstocked item? Log it as a lost sale so Flow can analyze demand patterns.
          </p>
          <button
            onClick={() => {
              setLostSaleName(search);
              setLostSaleQty('1');
              setShowLostSaleModal(true);
            }}
            className="px-4 py-2 rounded-xl bg-destructive text-white text-xs font-display font-bold hover:bg-destructive/90 active:scale-95 transition-transform shadow-md"
          >
            <NotebookPen className="w-3.5 h-3.5 inline-block -mt-0.5 mr-1" />Record Lost Sale for "{search}"
          </button>
        </div>
      )}

      {categories.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {categories.map(c => (
            <button key={c} onClick={() => setCategory(c)}
              className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-display font-semibold border transition-colors ${
                category === c ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 text-muted-foreground border-border/20'
              }`}>{c}</button>
          ))}
        </div>
      )}

      {visibleProducts.length === 0 ? (
        <div className="bg-card border border-border rounded-xl p-6 text-center text-sm text-muted-foreground">
          {store.products.length === 0 ? 'Add products in the Stock tab to start selling.' : 'No products match.'}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 w-full">
          {visibleProducts.map(p => {
            const avail = getAvailableQty(p.id);
            const isTop = topSellerIds.has(p.id);
            const isFast = fastSellingIds.has(p.id);
            const isLow = p.quantity <= 3;
            const inCart = cart.filter(c => c.productId === p.id).reduce((s, c) => s + c.quantity, 0);
            
            const currentSaleType = selectedSaleTypes[p.id] || (globalSaleMode === 'retail' ? 'single' : 'carton');
            const cartonPrice = p.sellingPrice;
            const singlePrice = salePrice(p, 'single');
            const activePrice = currentSaleType === 'single' ? singlePrice : cartonPrice;
            const isSingleStockAvailable = p.singlesPerCarton ? (avail * p.singlesPerCarton + 1e-8 >= 1) : (avail >= 1);
            const canSell = !!store.managerSettings?.backorderSellingEnabled || (currentSaleType === 'single' ? isSingleStockAvailable : avail + 1e-8 >= 1);

            return (
              <div key={p.id} className="relative rounded-2xl bg-card border border-border/40 p-3.5 flex flex-col justify-between min-h-[195px]">
                {isTop && (
                  <span className="absolute top-3 right-3 text-[9px] px-1.5 py-0.5 rounded-full border border-primary/30 bg-primary/10 text-primary font-display font-bold">
                    <Star className="w-2.5 h-2.5 inline-block -mt-0.5 mr-0.5" />TOP
                  </span>
                )}
                <div 
                  className="cursor-pointer text-left flex-1 select-none hover:opacity-90 transition-opacity" 
                  onClick={() => setSelectedDetailProduct(p)}
                >
                  <p className="text-sm font-display font-bold text-foreground line-clamp-1 pr-12">{p.name}</p>
                  <p className="text-xs text-muted-foreground mt-1">{getStockDisplay(p)}</p>
                  <div className="flex gap-1.5 mt-1 flex-wrap">
                    {isFast && <span className="text-[9px] text-primary bg-primary/5 px-1.5 py-0.5 rounded-md border border-primary/20"><Flame className="w-2.5 h-2.5 inline-block -mt-0.5 mr-0.5" />Fast</span>}
                    {isLow && (
                      <span className="text-[10px] text-rose-400 flex items-center gap-1 font-display font-bold mt-0.5">
                        <AlertTriangle className="w-2.5 h-2.5 inline-block -mt-0.5 mr-0.5" />Low stock
                      </span>
                    )}
                  </div>
                </div>
                <div className="mt-2 space-y-2">
                  {p.isCartonSingleEnabled && (
                    <div className="grid grid-cols-2 gap-1 bg-surface-2 p-0.5 rounded-lg text-[10px] font-display font-bold">
                      <button
                        type="button"
                        onClick={() => setSelectedSaleTypes(prev => ({ ...prev, [p.id]: 'carton' }))}
                        className={`py-1 rounded-md transition-colors text-center ${currentSaleType === 'carton' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                      >
                        <Package className="w-2.5 h-2.5 inline-block -mt-0.5 mr-0.5" />Carton
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedSaleTypes(prev => ({ ...prev, [p.id]: 'single' }))}
                        className={`py-1 rounded-md transition-colors text-center ${currentSaleType === 'single' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                      >
                        <Box className="w-2.5 h-2.5 inline-block -mt-0.5 mr-0.5" />Single
                      </button>
                    </div>
                  )}

                  <div className="flex items-center justify-between">
                    <span className="text-primary font-display font-black text-sm block">
                      ₦{activePrice.toLocaleString()}
                    </span>
                    {p.isCartonSingleEnabled && (
                      <span className="text-[10px] text-muted-foreground font-semibold">
                        {currentSaleType === 'single' ? '/ pc' : '/ ctn'}
                      </span>
                    )}
                  </div>
                  
                  {/* Buttons Row */}
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => handleInstantSell(p.id)}
                      disabled={!canSell}
                      className="flex-1 h-9 rounded-xl bg-[hsl(var(--quick-sell-bg))] text-[hsl(var(--quick-sell-foreground))] text-xs font-display font-black hover:bg-[hsl(var(--quick-sell-hover))] disabled:opacity-40 active:scale-95 transition-transform flex items-center justify-center gap-1 shadow-sm transition-colors duration-200"
                      aria-label="Instant sell"
                    >
                      <Zap className="w-3 h-3" /> Sell
                    </button>
                    <button
                      onClick={() => handleQuickAdd(p.id)}
                      disabled={!canSell}
                      className="w-9 h-9 rounded-full bg-yellow-500 text-primary-foreground font-black text-lg hover:bg-yellow-400 disabled:opacity-40 active:scale-95 transition-transform flex items-center justify-center shadow-sm relative shrink-0"
                      aria-label="Add to cart"
                    >
                      <Plus className="w-4 h-4 stroke-[3]" />
                      {inCart > 0 && (
                        <span className="absolute -top-1 -right-1 bg-rose-500 text-white text-[9px] rounded-full w-4 h-4 flex items-center justify-center font-bold">
                          {inCart}
                        </span>
                      )}
                    </button>
                  </div>
                  
                  {/* Custom qty Button */}
                  <button
                    onClick={() => { setCustomQtyFor(p.id); setCustomQty('1'); }}
                    className="w-full h-8 rounded-xl bg-surface-2 text-muted-foreground hover:text-foreground hover:bg-surface-3 transition-colors text-[10px] font-display font-semibold"
                  >
                    Custom qty
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Custom qty popover */}
      {customQtyFor && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-4" onClick={() => setCustomQtyFor(null)}><ScrollLock />
          <div className="w-full max-w-sm bg-card border border-border rounded-2xl p-4 space-y-3" onClick={e => e.stopPropagation()}>
            <p className="font-display font-bold text-sm">{store.products.find(p => p.id === customQtyFor)?.name}</p>
            <input autoFocus type="number" min="0.01" step="any" value={customQty} onChange={e => setCustomQty(e.target.value)}
              className="w-full p-3 rounded-lg bg-surface-2 border border-border text-center text-lg font-display" />
            <div className="flex gap-2">
              <button onClick={() => setCustomQtyFor(null)} className="flex-1 p-2.5 rounded-lg bg-surface-2 text-sm">Cancel</button>
              <button onClick={handleCustomAdd} className="flex-1 p-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-bold">Add to cart</button>
            </div>
          </div>
        </div>
      )}

      {/* Floating cart bar */}
      {cart.length > 0 && !checkoutOpen && (
        <button onClick={() => openCheckout()}
          className="fixed left-1/2 -translate-x-1/2 bottom-24 z-40 px-5 py-3 rounded-full bg-primary text-primary-foreground font-display font-bold text-sm shadow-lg flex items-center gap-2 active:scale-95">
          <ShoppingCart className="w-4 h-4" /> {cartCount} · ₦{cartSubtotal.toLocaleString()} →
        </button>
      )}

      {/* CHECKOUT */}
      {checkoutOpen && (
        <div className="fixed inset-0 z-50 bg-background/90 backdrop-blur-sm flex items-end sm:items-center justify-center" onClick={() => setCheckoutOpen(false)}><ScrollLock />
          <div className="w-full max-w-md bg-card border-t sm:border border-border rounded-t-2xl sm:rounded-2xl max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="sticky top-0 bg-card border-b border-border p-3 flex items-center justify-between">
              <div>
                <h3 className="font-display font-bold text-base">Checkout</h3>
                <p className="text-[10px] text-muted-foreground">{cartCount} item{cartCount !== 1 ? 's' : ''}</p>
              </div>
              <button onClick={() => setCheckoutOpen(false)} className="text-destructive text-lg">×</button>
            </div>

            <div className="p-3 space-y-3">
              {/* Order summary */}
              <div className="rounded-lg bg-surface-2/60 p-2.5 space-y-1.5">
                <p className="text-[10px] font-display font-bold text-muted-foreground uppercase">Order Summary</p>
                {cart.map((item, i) => {
                  const p = store.products.find(x => x.id === item.productId);
                  const isCartonSingle = p?.isCartonSingleEnabled;
                  return (
                    <div key={i} className="flex items-center gap-2 text-xs">
                      <div className="flex-1 min-w-0">
                        <p className="truncate font-medium flex items-center gap-1.5 flex-wrap">
                          <span>{item.productName}</span>
                          {isCartonSingle ? (
                            <button
                              type="button"
                              onClick={() => {
                                const nextType = item.saleType === 'carton' ? 'single' : 'carton';
                                const unit = salePrice(p, nextType);
                                const cost = nextType === 'carton' ? p.costPrice : (p.costPrice / (p.singlesPerCarton || 1));
                                const updated = [...cart];
                                updated[i] = { ...item, saleType: nextType, unitPrice: unit, costPrice: cost };
                                setCart(updated);
                              }}
                              className="text-[8px] bg-primary/10 hover:bg-primary/20 text-primary px-1 py-0.5 rounded font-bold cursor-pointer transition-colors"
                              title="Click to toggle Carton/Single"
                            >
                              {item.saleType === 'carton' ? 'Carton' : 'Single'}
                            </button>
                          ) : null /* Sold only one way: no carton or piece to name. It said "Carton" for a 1kg bag of rice. */}
                        </p>
                        <p className="text-[9px] text-muted-foreground">₦{item.unitPrice.toLocaleString()} each</p>
                      </div>
                      <div className="flex items-center gap-1">
                        <button onClick={() => changeCartQty(i, -1)} className="w-5 h-5 rounded bg-card border border-border flex items-center justify-center text-xs font-bold">−</button>
                        <span className="w-5 text-center text-xs font-bold">{item.quantity}</span>
                        <button onClick={() => changeCartQty(i, 1)} className="w-5 h-5 rounded bg-card border border-border flex items-center justify-center text-xs font-bold">+</button>
                        <button onClick={() => changeCartQty(i, -item.quantity)} className="w-5 h-5 rounded bg-destructive/10 hover:bg-destructive/20 text-destructive flex items-center justify-center font-bold text-xs ml-0.5 active:scale-90 transition-transform" title="Remove item">×</button>
                      </div>
                      <span className="w-16 text-right text-primary font-display font-bold text-xs">₦{(item.unitPrice * item.quantity).toLocaleString()}</span>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-1 text-xs">
                <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span>₦{cartSubtotal.toLocaleString()}</span></div>
                <div className="flex justify-between items-center">
                  <span className="text-muted-foreground">Discount</span>
                  <input type="number" value={discount} placeholder="0" onChange={e => { setDiscount(e.target.value); setDiscountManuallyEdited(true); }}
                    className="w-20 p-1 rounded bg-surface-2 border border-border text-right text-xs text-foreground" />
                </div>

                {/* Smart Discounts Recommendations */}
                {cartSmartDiscounts.length > 0 && (
                  <div className="p-2 rounded bg-yellow-500/10 border border-yellow-500/20 my-1 space-y-1 text-left">
                    <p className="text-[9px] font-display font-bold text-yellow-500 uppercase tracking-wider flex items-center gap-1">
                      ✨ Flow Smart Discount Promo
                    </p>
                    {cartSmartDiscounts.map(sd => (
                      <button
                        key={sd.productId}
                        type="button"
                        onClick={() => {
                          setDiscount(String(sd.discountAmount));
                          setDiscountManuallyEdited(true);
                          showToast(`Applied ₦${sd.discountAmount} discount for ${sd.productName}`);
                        }}
                        className="w-full flex items-center justify-between p-1 bg-surface-2 hover:border-yellow-500/50 border border-border rounded text-[9px] font-semibold transition-colors text-foreground"
                      >
                        <span>Apply {sd.suggestedPct}% off slow-moving <span className="font-bold">{sd.productName}</span></span>
                        <span className="text-success font-bold">-₦{sd.discountAmount}</span>
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex justify-between text-[10px]"><span className="text-muted-foreground">Profit</span><span className="text-success">₦{money(cartProfit - discountNum).toLocaleString()}</span></div>
                <div className="flex justify-between font-display font-bold pt-1 border-t border-border text-sm">
                  <span>Total</span><span className="text-primary">₦{total.toLocaleString()}</span>
                </div>
              </div>

              {/* Payment */}
              <div className="space-y-1.5">
                <p className="text-[10px] font-display font-bold text-muted-foreground uppercase">Payment</p>
                <div className="flex items-center justify-between rounded-lg border border-primary/30 p-2 bg-surface-2/40">
                  <span className="text-xs font-display font-semibold text-muted-foreground">Customer Paid</span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted-foreground text-xs">₦</span>
                    <input type="number" value={paidAmount} onChange={e => onPaidChange(e.target.value)}
                      className="w-24 bg-card border border-border rounded px-1.5 py-0.5 text-right text-sm font-display font-bold focus:outline-none focus:border-primary" />
                    <button onClick={() => onPaidChange(String(total))} className="text-[10px] text-primary px-1.5 py-0.5 rounded bg-primary/10 hover:bg-primary/20 font-semibold">Full</button>
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {[1000, 2000, 5000, 10000].map(v => (
                    <button key={v} onClick={() => onPaidChange(String(tendered + v))}
                      className="py-1 rounded-lg border border-primary/20 text-primary text-[10px] font-display font-semibold">+{v / 1000}k</button>
                  ))}
                </div>
                <div className="flex justify-between text-xs pt-0.5">
                  <span className="text-muted-foreground">Balance</span>
                  <span className={`font-display font-bold ${balanceTone}`}>₦{balance.toLocaleString()}</span>
                </div>
                {/* The one number the counter needs before the customer walks
                    away, said plainly rather than left as mental arithmetic. */}
                {change > 0 && (
                  <div className="flex justify-between items-baseline text-sm pt-0.5">
                    <span className="text-muted-foreground">Change to give</span>
                    <span className="font-display font-black text-warning">₦{change.toLocaleString()}</span>
                  </div>
                )}
              </div>

              {/* Method */}
              <div className="space-y-1.5">
                <p className="text-[10px] font-display font-bold text-muted-foreground uppercase">Payment Method</p>
                <div className="grid grid-cols-4 gap-1.5">
                  {([['transfer', 'Transfer'], ['pos', 'Card'], ['cash', 'Cash'], ['mixed', 'Mixed']] as const).map(([m, label]) => (
                    <button key={m} onClick={() => setMethod(m)}
                      className={`py-1.5 rounded-lg border text-center text-xs font-display font-semibold transition-all ${
                        method === m ? 'border-success bg-success/10 text-success-foreground' : 'border-border bg-surface-2 text-muted-foreground'
                      }`}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {method === 'mixed' && (
                <div className="space-y-1.5">
                  <label className="text-xs">Cash received
                    <input aria-label="Cash portion" type="number" min="0" step="0.01" value={mixedCash} onChange={e => setMixedCash(e.target.value)} className="w-full p-2 rounded border border-border bg-card" />
                  </label>
                  <p className="text-xs">Bank / card: ₦{money(Math.min(paidNum, total) - (Number(mixedCash) || 0)).toLocaleString()}</p>
                </div>
              )}

              {/* Save as */}
              {balance > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[10px] font-display font-bold text-muted-foreground uppercase">Save as</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button onClick={() => setSaveAs('paid')}
                      className={`py-1.5 px-3 rounded-lg border text-center text-xs font-display font-semibold transition-all ${
                        saveAs === 'paid' ? 'border-success bg-success/10 text-success-foreground' : 'border-border bg-surface-2 text-muted-foreground'
                      }`}>
                      Paid in Full
                    </button>
                    <button onClick={() => setSaveAs('pending')}
                      className={`py-1.5 px-3 rounded-lg border text-center text-xs font-display font-semibold transition-all ${
                        saveAs === 'pending' ? 'border-warning bg-warning/10 text-warning-foreground' : 'border-border bg-surface-2 text-muted-foreground'
                      }`}>
                      Pending Payment
                    </button>
                  </div>
                </div>
              )}

              {currentUser?.role === 'owner' && (
                <label className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>Sold on another day? (up to 30 days back)</span>
                  <input type="date" value={soldOn} max={localDay(new Date())} min={localDay(new Date(Date.now() - 30 * 86_400_000))}
                    onChange={e => setSoldOn(e.target.value)} className="rounded-md border border-border bg-background px-2 py-1 text-foreground" />
                </label>
              )}

              {/* Customer */}
              {(saveAs === 'pending' || customerOpen) && (
                <div className="space-y-1.5 rounded-lg border border-border p-2 bg-surface-2/40">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-display font-bold text-muted-foreground uppercase"><User className="w-3 h-3 inline-block -mt-0.5 mr-1" />Customer {saveAs === 'pending' ? '(required)' : '(optional)'}</span>
                    {saveAs !== 'pending' && (
                      <button onClick={() => setCustomerOpen(false)} className="text-destructive text-[10px] font-semibold hover:underline">
                        Remove
                      </button>
                    )}
                  </div>
                  {/* A credit sale is the one place a name absolutely must
                      match an existing customer: the debt is filed under
                      whatever is typed, so a second spelling is a second
                      person who never appears to owe anything. */}
                  <div className="grid grid-cols-2 gap-1.5 relative">
                    <input placeholder="Name" value={customerName} onChange={e => { setCustomerName(e.target.value); setCustomerId(undefined); setPickedCustomer(false); setNameFocused(true); }}
                      onFocus={() => setNameFocused(true)}
                      className="p-1.5 rounded bg-card border border-border text-xs w-full" />
                    <div className="relative">
                      <input placeholder="Phone" value={customerPhone} onChange={e => { setCustomerPhone(e.target.value); setCustomerId(undefined); setPickedCustomer(false); }}
                        className="p-1.5 pr-9 rounded bg-card border border-border text-xs w-full" />
                      <ContactPickButton className="right-0.5 w-7 h-7" onPick={(phone, pickedName) => {
                        setCustomerPhone(phone);
                        setPickedCustomer(false);
                        if (pickedName && !customerName.trim()) setCustomerName(pickedName);
                      }} />
                    </div>
                    <CustomerSuggestions
                      customers={directory}
                      query={customerName}
                      enabled={nameFocused && !pickedCustomer}
                      onPick={customer => {
                        setCustomerId(store.customers?.some(c => c.id === customer.id) ? customer.id : undefined);
                        setCustomerName(customer.name);
                        setCustomerPhone(customer.phone || '');
                        setPickedCustomer(true);
                      }}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <DateField value={dueDate} onChange={setDueDate} placeholder="Due date" className="h-9 text-xs" />
                    <input placeholder="Notes" value={customerNote} onChange={e => setCustomerNote(e.target.value)}
                      className="p-1.5 rounded bg-card border border-border text-xs w-full" />
                  </div>
                </div>
              )}
              {saveAs !== 'pending' && !customerOpen && (
                <button onClick={() => setCustomerOpen(true)} className="w-full py-1.5 px-3 rounded-lg bg-surface-2 border border-border text-left text-[11px] flex items-center justify-between text-muted-foreground hover:bg-surface-2/80 transition-colors">
                  <span className="flex items-center gap-1.5"><User className="w-3.5 h-3.5" /> Add Customer Details (Optional)</span>
                  <span>+</span>
                </button>
              )}

              <button onClick={handleConfirm}
                className="w-full py-2.5 rounded-xl bg-success text-white font-display font-bold text-sm active:scale-[0.98]">
                <Lock className="w-3.5 h-3.5" /> Save Sale
              </button>
            </div>
          </div>
        </div>
      )}

      {scanning && (
        <BarcodeScanner title="Scan to Sell" subtitle="Aim at the product's barcode"
          onClose={() => setScanning(false)} onDetected={handleBarcodeDetected} />
      )}

      {variantPickerProduct && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setVariantPickerProduct(null)}><ScrollLock />
          <div className="bg-card border border-border rounded-3xl p-6 w-full max-w-sm animate-scale-up space-y-4 text-left" onClick={e => e.stopPropagation()}>
            <div>
              <span className="text-[10px] text-yellow-500 font-bold uppercase tracking-wider">Multiple Variants Found</span>
              <h3 className="font-display font-bold text-base text-foreground mt-0.5">{variantPickerProduct.name}</h3>
              <p className="text-xs text-muted-foreground mt-0.5">Please select the correct packaging/size to add to the cart.</p>
            </div>
            
            <div className="space-y-2 pt-2">
              <button
                onClick={() => {
                  addToCart(variantPickerProduct.id, 1, 'carton');
                  setVariantPickerProduct(null);
                  showToast(`✓ Added 1 Carton of ${variantPickerProduct.name} to cart`);
                }}
                className="w-full p-3.5 rounded-2xl bg-surface-2 border border-border hover:border-yellow-500/40 text-left flex items-center justify-between transition cursor-pointer active:scale-95"
              >
                <div>
                  <p className="text-xs font-bold text-foreground"><Package className="w-3 h-3 inline-block -mt-0.5 mr-1" />Carton Package</p>
                  <p className="text-[10px] text-muted-foreground mt-0.5">Price per Carton</p>
                </div>
                <span className="text-xs font-display font-bold text-yellow-500">₦{(variantPickerProduct.sellingPrice || 0).toLocaleString()}</span>
              </button>

              <button
                onClick={() => {
                  addToCart(variantPickerProduct.id, 1, 'single');
                  setVariantPickerProduct(null);
                  showToast(`✓ Added 1 Single of ${variantPickerProduct.name} to cart`);
                }}
                className="w-full p-3.5 rounded-2xl bg-surface-2 border border-border hover:border-yellow-500/40 text-left flex items-center justify-between transition cursor-pointer active:scale-95"
              >
                <div>
                  <p className="text-xs font-bold text-foreground"><Box className="w-3 h-3 inline-block -mt-0.5 mr-1" />Single Unit</p>
                  <p className="text-[10px] text-muted-foreground mt-0.5">Price per Single</p>
                </div>
                <span className="text-xs font-display font-bold text-yellow-500">
                  ₦{(salePrice(variantPickerProduct, 'single')).toLocaleString()}
                </span>
              </button>
            </div>

            <button
              onClick={() => setVariantPickerProduct(null)}
              className="w-full py-2.5 rounded-xl bg-surface-3 border border-border text-foreground hover:bg-surface-2 font-display font-bold text-xs cursor-pointer transition active:scale-95 text-center mt-2"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {notFoundBarcode && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setNotFoundBarcode(null)}><ScrollLock />
          <div className="bg-card border border-border rounded-3xl p-6 w-full max-w-sm animate-scale-up space-y-4 text-center" onClick={e => e.stopPropagation()}>
            <Search className="w-10 h-10 text-muted-foreground" />
            <div>
              <h3 className="font-display font-bold text-base text-foreground">Barcode Not Found</h3>
              <p className="text-xs text-muted-foreground mt-1">No product matches barcode: <span className="font-mono text-yellow-500 font-bold">{notFoundBarcode}</span></p>
            </div>
            <div className="flex flex-col gap-2 pt-2">
              <button
                onClick={() => {
                  setNotFoundBarcode(null);
                  setScanning(true);
                }}
                className="w-full py-2.5 rounded-xl bg-yellow-500 hover:brightness-110 text-black font-display font-bold text-xs cursor-pointer transition active:scale-95"
              >
                Scan Again
              </button>
              <button
                onClick={() => setNotFoundBarcode(null)}
                className="w-full py-2.5 rounded-xl bg-surface-2 border border-border text-foreground hover:bg-surface-3 font-display font-bold text-xs cursor-pointer transition active:scale-95"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}


      {showLostSaleModal && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-4" onClick={() => setShowLostSaleModal(false)}><ScrollLock />
          <div className="w-full max-w-sm bg-card border border-border rounded-2xl p-5 space-y-3 text-left animate-slide-up" onClick={e => e.stopPropagation()}>
            <div className="flex justify-between items-center mb-1">
              <h3 className="font-display font-bold text-base">Record Lost Sale</h3>
              <button onClick={() => setShowLostSaleModal(false)} className="text-xl text-muted-foreground hover:text-foreground">×</button>
            </div>
            <p className="text-xs text-muted-foreground">
              Log sales lost due to lack of stock so that Flow can recommend replenishment.
            </p>
            <div className="space-y-3">
              <div>
                <label className="text-[10px] text-muted-foreground uppercase font-bold">Product Name</label>
                <input
                  type="text"
                  value={lostSaleName}
                  onChange={e => setLostSaleName(e.target.value)}
                  placeholder="e.g. Peak Milk"
                  className="w-full p-2.5 rounded-lg bg-surface-2 border border-border text-foreground text-sm focus:outline-none focus:border-primary"
                />
              </div>
              <div>
                <label className="text-[10px] text-muted-foreground uppercase font-bold">Quantity Requested</label>
                <input
                  type="number"
                  min="1"
                  value={lostSaleQty}
                  onChange={e => setLostSaleQty(e.target.value)}
                  className="w-full p-2.5 rounded-lg bg-surface-2 border border-border text-foreground text-sm focus:outline-none focus:border-primary"
                />
              </div>
              <button
                onClick={handleRecordLostSale}
                className="w-full p-2.5 rounded-lg bg-primary text-primary-foreground font-display font-semibold hover:opacity-90 text-sm"
              >
                Log Lost Sale
              </button>
            </div>
          </div>
        </div>
      )}

      {lastSales && <SaleReceipt store={store} sale={lastSales} onClose={() => setLastSales(null)} onUpdateStore={onUpdate} />}

      {/* Product Details Modal */}
      {selectedDetailProduct && (() => {
        const p = selectedDetailProduct;
        const isOwnerOrManager = currentUser?.role === 'owner' || currentUser?.role === 'manager';
        
        // Stock math
        const avail = p.quantity;
        let stockText = `${avail} units left`;
        if (p.isCartonSingleEnabled && p.singlesPerCarton) {
          const cartons = Math.floor(avail);
          const singles = Math.round((avail - cartons) * p.singlesPerCarton);
          stockText = `${cartons} ctn & ${singles} pcs (${avail * p.singlesPerCarton} total pcs)`;
        }

        const margin = p.sellingPrice > 0 ? Math.round(((p.sellingPrice - p.costPrice) / p.sellingPrice) * 100) : 0;
        const profit = p.sellingPrice - p.costPrice;

        return (
          <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-4" onClick={() => setSelectedDetailProduct(null)}>
            <div className="w-full max-w-sm bg-card border border-border rounded-2xl p-5 space-y-4 animate-slide-up text-left" onClick={e => e.stopPropagation()}>
              <div className="flex justify-between items-start">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center text-2xl animate-pulse">
                    <Package className="w-8 h-8 text-muted-foreground" />
                  </div>
                  <div>
                    <h3 className="font-display font-bold text-base text-foreground leading-tight">{p.name}</h3>
                    <p className="text-[10px] text-muted-foreground mt-0.5 capitalize bg-surface-2 border border-border/80 px-2 py-0.5 rounded-full inline-block">
                      {p.category}
                    </p>
                  </div>
                </div>
                <button onClick={() => setSelectedDetailProduct(null)} className="w-7 h-7 rounded-full bg-surface-2 hover:bg-surface-3 flex items-center justify-center text-sm border border-border">✕</button>
              </div>

              <div className="space-y-2.5 pt-2">
                {/* Stock Level */}
                <div className="flex justify-between items-center py-2 px-3 bg-surface-2 border border-border rounded-xl">
                  <span className="text-xs text-muted-foreground font-semibold">Available Stock</span>
                  <span className="text-xs font-display font-bold text-foreground">{stockText}</span>
                </div>

                {/* Barcode */}
                <div className="flex justify-between items-center py-2 px-3 bg-surface-2 border border-border rounded-xl">
                  <span className="text-xs text-muted-foreground font-semibold">Barcode</span>
                  <span className="text-xs font-mono font-bold text-foreground">{p.barcode || 'Not Linked'}</span>
                </div>

                {/* Carton / Single breakdown */}
                {p.isCartonSingleEnabled && (
                  <div className="p-3 bg-surface-2 border border-border rounded-xl space-y-1.5">
                    <p className="text-[10px] text-muted-foreground uppercase font-bold tracking-wider">Carton / Single Breakdown</p>
                    <div className="flex justify-between text-xs">
                      <span>Singles per Carton</span>
                      <strong className="text-foreground">{p.singlesPerCarton} pcs</strong>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span>Single Selling Price</span>
                      <strong className="text-foreground">₦{(salePrice(p, 'single')).toLocaleString()}</strong>
                    </div>
                  </div>
                )}

                {/* Prices & Profitability (Visible to Owner/Manager only) */}
                <div className="p-3 bg-surface-2 border border-border rounded-xl space-y-2">
                  <div className="flex justify-between items-center text-xs">
                    <span className="text-muted-foreground font-semibold">Selling Price</span>
                    <strong className="text-sm font-display font-bold text-primary">₦{p.sellingPrice.toLocaleString()}</strong>
                  </div>
                  
                  {isOwnerOrManager && (
                    <div className="border-t border-border/40 pt-2 mt-2 space-y-2">
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-muted-foreground">Cost Price</span>
                        <strong className="text-foreground font-semibold">₦{p.costPrice.toLocaleString()}</strong>
                      </div>
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-muted-foreground">Markup Margin</span>
                        <strong className="text-emerald-400 font-bold">{margin}%</strong>
                      </div>
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-muted-foreground">Net Profit / Carton</span>
                        <strong className="text-emerald-400 font-bold">₦{profit.toLocaleString()}</strong>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-2">
                <button
                  onClick={() => {
                    handleQuickAdd(p.id);
                    setSelectedDetailProduct(null);
                  }}
                  className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-display font-bold text-sm shadow-md active:scale-95 transition-transform"
                >
                  ✓ Add to Cart
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {activeMilestone && (
        <MilestoneCelebration
          milestone={activeMilestone}
          onDismiss={() => {
            onUpdate(markMilestoneReached(store, activeMilestone.id));
            setActiveMilestone(null);
          }}
        />
      )}
    </div>
  );
}
