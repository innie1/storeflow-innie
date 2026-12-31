import { useEffect, useMemo, useState } from 'react';
import { COMMON_LAUNDRY_SERVICES } from '@/lib/laundry-intake';
import PricingAdvisor from '@/components/PricingAdvisor';
import PriceRunThrough from '@/components/laundry/PriceRunThrough';
import { getLaundryDepositRule, setLaundryDepositRule } from '@/lib/laundry-money';
import type { Product, StoreData } from '@/types/store';
import { addProduct, deleteProduct, saveStore, updateProduct } from '@/lib/store-data';
import { showToast } from '@/components/Toast';
import {
  addLaundryGarmentType,
  getExplicitLaundryGarmentPrice,
  getLaundryGarmentPrice,
  getLaundryPricingConfig,
  publishLaundryPricingToTemplate,
  removeLaundryGarmentType,
  renameLaundryGarmentType,
  seedLaundryGarmentPrices,
  setLaundryGarmentPrice,
  setLaundryServicePriceForAll,
} from '@/lib/laundry-pricing';
import { getStoredServicePricing, type ServicePricing } from '@/lib/service-pricing';
import { Check, ChevronDown, ChevronRight, ChevronUp, Ellipsis, Pencil, Plus, Power, Search, Shirt, Trash2, X } from 'lucide-react';
import SheetHandle from '@/components/SheetHandle';
import ScrollLock from '@/components/ScrollLock';
import ServiceChangeApprovals from '@/components/laundry/ServiceChangeApprovals';

interface Props {
  store: StoreData;
  onUpdate: (store: StoreData) => void;
  currentUser?: { name?: string; role?: string };
}

const TURNAROUND_OPTIONS = ['Same day', '24 hours', '48 hours', '3 days', '1 week'];
/** Price rows shown before "Show all". */
const GARMENTS_SHOWN = 5;

interface ServiceDraft {
  name: string;
  turnaround: string;
  pricing: ServicePricing;
  defaultPrice: string;
}

const emptyDraft = (): ServiceDraft => ({
  name: '',
  turnaround: '24 hours',
  pricing: 'per_piece',
  defaultPrice: '',
});

export default function LaundryPricingSetup({ store, onUpdate, currentUser }: Props) {
  const [depositInput, setDepositInput] = useState(String(getLaundryDepositRule(store).percent || 0));
  const allServices = useMemo(() => (store.products || []).filter(product => product.isService), [store.products]);
  const config = getLaundryPricingConfig(store);
  const [selectedServiceId, setSelectedServiceId] = useState(() => String(allServices.find(service => !service.discontinued)?.id || allServices[0]?.id || ''));
  const [customGarment, setCustomGarment] = useState('');
  const [customGarmentPrice, setCustomGarmentPrice] = useState('');
  const [showServiceForm, setShowServiceForm] = useState(false);
  const [editingServiceId, setEditingServiceId] = useState<string | null>(null);
  const [editingGarment, setEditingGarment] = useState<string | null>(null);
  const [garmentNameDraft, setGarmentNameDraft] = useState('');
  const [draft, setDraft] = useState<ServiceDraft>(emptyDraft);
  const [showGarmentPrices, setShowGarmentPrices] = useState(false);
  /** Typed in the search box above the price rows. */
  const [garmentSearch, setGarmentSearch] = useState('');
  /** The small windows: the service's options, adding a clothing type, the deposit row. */
  const [serviceMenu, setServiceMenu] = useState(false);
  const [addingGarment, setAddingGarment] = useState(false);
  const [depositOpen, setDepositOpen] = useState(false);
  /** The one-at-a-time run through every price. */
  const [runThrough, setRunThrough] = useState(false);
  /** After a price is typed: is it the price for everything, or set each one? */
  const [pricePrompt, setPricePrompt] = useState<{ serviceId: string; name: string; price: number; applied: boolean } | null>(null);

  const selectedService = allServices.find(service => String(service.id) === selectedServiceId) || allServices[0] || null;
  const selectedPricing = selectedService ? getStoredServicePricing(selectedService) : 'per_piece';
  /** Services in use first; those switched off at the end. */
  const orderedServices = [...allServices].sort((a, b) => Number(!!a.discontinued) - Number(!!b.discontinued));

  const persist = (next: StoreData) => {
    const published = publishLaundryPricingToTemplate(next);
    saveStore(published);
    onUpdate(published);
    /*
     * STOREFLOW_LAUNDRY_PRICE_SYNC: the price list reaches the cloud, and the
     * customers' storefront, with the shop's own save - one at a time, in
     * order. It used to be sent straight to the cloud as well, on every edit.
     * Two quick edits (Washlie, 25 Nov, 5:57pm: a price, then a rename) went
     * up side by side, the older landed last, and the shop's next save found
     * a price list it had never sent - "Another device changed laundryPricing".
     * The other device was the same phone.
     */
    return published;
  };

  useEffect(() => {
    const seeded = seedLaundryGarmentPrices(store);
    const published = publishLaundryPricingToTemplate(seeded);
    if (JSON.stringify((published as any).laundryPricing) !== JSON.stringify((store as any).laundryPricing) ||
        JSON.stringify((published as any).businessTemplate?.laundryPricing) !== JSON.stringify((store as any).businessTemplate?.laundryPricing)) {
      saveStore(published);
      onUpdate(published);
      /*
       * STOREFLOW_LAUNDRY_OPEN_REPAIR: opening Price List repairs older
       * stores, only when there is something to repair, and the repair goes
       * up with the shop's own save. It used to publish straight to the
       * cloud on every opening: a phone with an older price list put it back
       * over newer prices just by being looked at, even while its own sync
       * was held for review (Washlie, 25 Nov, 4:43pm).
       */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.products]);

  useEffect(() => {
    if (!selectedServiceId && allServices[0]) setSelectedServiceId(String(allServices[0].id));
    if (selectedServiceId && !allServices.some(service => String(service.id) === selectedServiceId) && allServices[0]) {
      setSelectedServiceId(String(allServices[0].id));
    }
  }, [allServices, selectedServiceId]);

  const saveGarmentPrice = (garment: string, raw: string) => {
    if (!selectedService) return;
    const value = Number(raw.replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(value) || value < 0) return showToast('Enter a valid price', 'error');
    persist(setLaundryGarmentPrice(store, String(selectedService.id), garment, value));
    showToast(`${garment} price saved`);
  };

  const addGarment = () => {
    const clean = customGarment.trim();
    if (!clean) return showToast('Enter a clothing type', 'error');

    const existing = config.garmentTypes.find(garment => garment.toLowerCase() === clean.toLowerCase());
    if (existing) {
      setShowGarmentPrices(true);
      setGarmentSearch('');
      setAddingGarment(false);
      setCustomGarment('');
      showToast(`${existing} is already in the price list`, 'info');
      window.setTimeout(() => {
        const rowId = 'laundry-garment-' + existing.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        document.getElementById(rowId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 0);
      return;
    }

    // A price typed here is what the item costs on every treatment, so a
    // merchant setting up a shop does not have to add the item, find it in the
    // grid, and type the price a second time. Blank falls back to the
    // treatment's own base price, which is what used to happen always.
    const typed = Number(customGarmentPrice);
    const hasTyped = customGarmentPrice.trim() !== '' && Number.isFinite(typed) && typed >= 0;

    let next = addLaundryGarmentType(store, clean);
    for (const service of allServices) {
      const price = hasTyped ? Math.round(typed) : Math.max(0, Number(service.sellingPrice) || 0);
      next = setLaundryGarmentPrice(next, String(service.id), clean, price);
    }
    next = seedLaundryGarmentPrices(next);
    persist(next);
    setCustomGarment('');
    setCustomGarmentPrice('');
    setShowGarmentPrices(true);
    setGarmentSearch('');
    setAddingGarment(false);
    showToast(
      hasTyped
        ? `${clean} added at ₦${Math.round(typed).toLocaleString()}`
        : `${clean} added to every laundry treatment`,
      'success',
    );
    window.setTimeout(() => {
      const rowId = 'laundry-garment-' + clean.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      document.getElementById(rowId)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 0);
  };

  const beginGarmentRename = (garment: string) => {
    setEditingGarment(garment);
    setGarmentNameDraft(garment);
  };

  const saveGarmentName = () => {
    if (!editingGarment) return;
    const clean = garmentNameDraft.trim();
    if (!clean) return showToast('Enter a clothing item name', 'error');
    if (config.garmentTypes.some(name => name.toLowerCase() === clean.toLowerCase() && name !== editingGarment)) {
      return showToast('That clothing item already exists', 'error');
    }
    persist(renameLaundryGarmentType(store, editingGarment, clean));
    setEditingGarment(null);
    setGarmentNameDraft('');
    showToast(`${editingGarment} renamed to ${clean}`);
  };

  const removeGarment = (garment: string) => {
    if (!window.confirm(`Remove ${garment} from the public laundry price list? Existing laundry records will not be changed.`)) return;
    persist(removeLaundryGarmentType(store, garment));
    setEditingGarment(null);
    showToast(`${garment} removed from the price list`);
  };

  const openNewService = () => {
    setEditingServiceId(null);
    setDraft(emptyDraft());
    setShowServiceForm(true);
  };

  const openEditService = (service: Product) => {
    setEditingServiceId(String(service.id));
    setDraft({
      name: service.name,
      turnaround: service.turnaround || '24 hours',
      pricing: getStoredServicePricing(service),
      defaultPrice: String(Math.max(0, Number(service.sellingPrice) || 0)),
    });
    setShowServiceForm(true);
  };

  const saveService = () => {
    const name = draft.name.trim();
    const defaultPrice = Number(draft.defaultPrice);
    if (!name) return showToast('Enter the service name', 'error');
    if (!Number.isFinite(defaultPrice) || defaultPrice < 0) return showToast('Enter a valid starting price', 'error');

    const serviceData: any = {
      name,
      description: draft.pricing === 'per_piece'
        ? 'Laundry treatment. Final price is calculated from each clothing item selected.'
        : 'Laundry service',
      costPrice: 0,
      sellingPrice: defaultPrice,
      quantity: 999999,
      category: 'Service',
      unit: draft.pricing === 'per_kg' ? 'kg' : draft.pricing === 'per_load' ? 'load' : 'pcs',
      isService: true,
      discontinued: false,
      turnaround: draft.turnaround,
      servicePricing: draft.pricing,
      serviceWorkflow: { mode: 'job', requiresStart: true, timer: false, allowPause: false, allowAddTime: false },
    };

    const before = editingServiceId ? allServices.find(service => String(service.id) === editingServiceId) : undefined;
    const knownIds = new Set((store.products || []).map(product => String(product.id)));
    let next: StoreData;
    if (editingServiceId) {
      next = updateProduct(store, editingServiceId, serviceData, currentUser?.name, currentUser?.role);
    } else {
      next = addProduct(store, serviceData, currentUser?.name, currentUser?.role);
    }
    const refreshedServices = (next.products || []).filter(product => product.isService);
    const target = editingServiceId
      ? refreshedServices.find(service => String(service.id) === editingServiceId)
      : refreshedServices.find(service => !knownIds.has(String(service.id))) || refreshedServices[refreshedServices.length - 1];

    /*
     * A typed price is the shop's price for every item.
     *
     * It used to be ignored for anything on the usual-rates list, so a shop
     * that said ₦500 found its shirts at one price and its duvets at another
     * that nobody had chosen. The usual rates are now only for a price left
     * empty. A new per-item service - or one just switched to per item - gets
     * the typed price on everything, then the shop is asked whether that is
     * the price for everything or whether to set each one.
     */
    const typed = draft.defaultPrice.trim() !== '' && defaultPrice > 0;
    const freshPerItem = draft.pricing === 'per_piece' && (!before || getStoredServicePricing(before) !== 'per_piece');
    const priceChanged = !!before && !freshPerItem && draft.pricing === 'per_piece'
      && Math.round(defaultPrice) !== Math.round(Number(before.sellingPrice) || 0);
    if (target && typed && freshPerItem) {
      next = setLaundryServicePriceForAll(next, String(target.id), defaultPrice);
    }

    next = seedLaundryGarmentPrices(next);
    persist(next);
    if (target) setSelectedServiceId(String(target.id));
    setShowServiceForm(false);
    if (target && typed && (freshPerItem || priceChanged)) {
      setPricePrompt({ serviceId: String(target.id), name: target.name, price: Math.round(defaultPrice), applied: freshPerItem });
      return;
    }
    showToast(editingServiceId ? 'Service updated' : 'Service added');
  };

  /** "Everything is ₦500", or go through and set each price. */
  const answerPricePrompt = (answer: 'all' | 'each' | 'keep') => {
    const prompt = pricePrompt;
    setPricePrompt(null);
    if (!prompt) return;
    if (answer === 'all' && !prompt.applied) {
      persist(setLaundryServicePriceForAll(store, prompt.serviceId, prompt.price));
    }
    if (answer === 'each') {
      setSelectedServiceId(prompt.serviceId);
      setRunThrough(true);
      return;
    }
    showToast(answer === 'keep' ? 'Service updated. Item prices kept' : `Every item in ${prompt.name} is ₦${prompt.price.toLocaleString()}`);
  };

  const toggleService = (service: Product) => {
    const next = updateProduct(store, service.id, { discontinued: !service.discontinued }, currentUser?.name, currentUser?.role);
    persist(next);
  };

  const removeService = (service: Product) => {
    if (!window.confirm(`Remove ${service.name}? Existing laundry records will not be changed.`)) return;
    persist(deleteProduct(store, service.id, currentUser?.name, currentUser?.role));
    setServiceMenu(false);
    showToast('Service removed');
  };

  return (
    <div className="px-4 py-4 max-w-2xl mx-auto pb-24 space-y-5">
      <ServiceChangeApprovals store={store} persist={persist} currentUser={currentUser} />
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display font-black text-xl text-foreground">Price list</h2>
        <button data-guide="add-service" onClick={openNewService} className="shrink-0 flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground font-display font-bold text-xs">
          <Plus className="w-4 h-4" /> Service
        </button>
      </div>

      {/* A fixed extra for rush jobs. Set, it puts an Emergency switch on the new-clothes screen. Owner only. */}
      {!store.staffDevice && (
        <label className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3">
          <span className="min-w-0">
            <span className="block text-sm font-display font-bold">🚨 Emergency fee</span>
            <span className="block text-[11px] text-muted-foreground">Added when a job is marked Emergency. Those jobs show first. Empty: no switch.</span>
          </span>
          <span className="flex items-center gap-1 shrink-0"><span className="font-black">₦</span>
            <input type="number" min={0} inputMode="numeric" aria-label="Emergency fee" placeholder="0"
              defaultValue={store.managerSettings?.emergencyFee || ''}
              onBlur={e => { const fee = Math.max(0, Math.round(Number(e.target.value) || 0)); if (fee !== (store.managerSettings?.emergencyFee || 0)) persist({ ...store, managerSettings: { ...store.managerSettings, emergencyFee: fee } as StoreData['managerSettings'] }); }}
              className="w-20 h-9 rounded-lg border border-border bg-surface-2 px-2 text-sm font-bold" />
          </span>
        </label>
      )}

      {/* What each service actually earns: one quiet line while every price
          covers its costs, a card only when one needs changing. */}
      {allServices.length > 0 && <PricingAdvisor store={store} onUpdate={persist} compact />}

      {runThrough && selectedService && (
        <PriceRunThrough
          store={store}
          service={selectedService}
          onUpdate={persist}
          onClose={() => setRunThrough(false)}
        />
      )}

      {pricePrompt && (
        <div className="fixed inset-0 z-[80] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => answerPricePrompt(pricePrompt.applied ? 'all' : 'keep')}>
          <ScrollLock />
          <div role="dialog" aria-label="Price for everything?" className="w-full max-w-sm rounded-t-3xl sm:rounded-3xl bg-background border border-border p-5 space-y-3" onClick={event => event.stopPropagation()}>
            <p className="text-[11px] uppercase text-primary font-black">{pricePrompt.name}</p>
            <h3 className="font-display font-black text-lg">Is ₦{pricePrompt.price.toLocaleString()} the price for everything?</h3>
            <p className="text-sm text-muted-foreground">
              {pricePrompt.applied
                ? `Every item - shirt, trousers, duvet and the rest - is ₦${pricePrompt.price.toLocaleString()} for now. If some cost more or less, set each one.`
                : `Your items have their own prices. Put ₦${pricePrompt.price.toLocaleString()} on every item, or go through them one at a time.`}
            </p>
            <button type="button" onClick={() => answerPricePrompt('all')} className="w-full h-12 rounded-xl bg-primary text-primary-foreground font-display font-black text-sm">
              Yes, ₦{pricePrompt.price.toLocaleString()} for everything
            </button>
            <button type="button" onClick={() => answerPricePrompt('each')} className="w-full h-12 rounded-xl bg-surface-2 border border-border font-display font-bold text-sm">
              No, let me set each price
            </button>
            {!pricePrompt.applied && (
              <button type="button" onClick={() => answerPricePrompt('keep')} className="w-full h-10 rounded-xl text-muted-foreground font-display font-bold text-sm">
                Keep my item prices
              </button>
            )}
          </div>
        </div>
      )}

      {allServices.length === 0 ? (
        <div className="rounded-2xl border border-border bg-card p-8 text-center">
          <Shirt className="w-7 h-7 text-primary mx-auto" />
          <p className="font-display font-black mt-3">Add your first laundry service</p>
          <p className="text-xs text-muted-foreground mt-1">e.g. Full Service, Wash Only, Dry Cleaning.</p>
          <button onClick={openNewService} className="mt-4 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-black">Add Service</button>
        </div>
      ) : (
        <>
          {/* The services, one row. Those switched off go to the end. */}
          <div className="-mx-4 px-4 flex gap-2 overflow-x-auto no-scrollbar" aria-label="Services">
            {orderedServices.map(service => {
              const active = String(service.id) === String(selectedService?.id);
              return (
                <button
                  key={service.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => { setSelectedServiceId(String(service.id)); setGarmentSearch(''); }}
                  className={`shrink-0 px-3 py-2 rounded-xl border text-left ${active ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-card'} ${service.discontinued ? 'opacity-50' : ''}`}
                >
                  <p className="text-xs font-black whitespace-nowrap">{service.name}</p>
                  <p className="text-[10px] text-muted-foreground mt-0.5 whitespace-nowrap">{service.discontinued ? 'Off' : service.turnaround || 'Normal turnaround'}</p>
                </button>
              );
            })}
          </div>

          {selectedService && (
            <section className="rounded-2xl border border-border bg-card overflow-hidden">
              <div className="p-4 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-display font-black text-base truncate">{selectedService.name}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {selectedService.discontinued ? 'Off' : selectedService.turnaround || 'Normal turnaround'}
                    {' · '}
                    {selectedPricing === 'per_piece'
                      ? 'each item has its own price'
                      : selectedPricing === 'per_kg'
                        ? `₦${Number(selectedService.sellingPrice || 0).toLocaleString()} per KG`
                        : selectedPricing === 'per_load'
                          ? `₦${Number(selectedService.sellingPrice || 0).toLocaleString()} per load`
                          : `one price, ₦${Number(selectedService.sellingPrice || 0).toLocaleString()}`}
                  </p>
                </div>
                {/* Turn off, edit and delete, behind one button. */}
                <button
                  type="button"
                  onClick={() => setServiceMenu(true)}
                  aria-label={`Options for ${selectedService.name}`}
                  className="w-9 h-9 shrink-0 rounded-lg border border-border flex items-center justify-center text-muted-foreground"
                >
                  <Ellipsis className="w-4 h-4" />
                </button>
              </div>

              {selectedPricing === 'per_piece' ? (
                <div>
                  <div className="px-4 pb-3 flex items-center gap-2">
                    {config.garmentTypes.length > GARMENTS_SHOWN && (
                      <label className="flex-1 min-w-0 h-10 flex items-center gap-2 px-3 rounded-xl bg-surface-2 border border-border">
                        <Search className="w-4 h-4 text-muted-foreground shrink-0" />
                        <input
                          value={garmentSearch}
                          onChange={event => setGarmentSearch(event.target.value)}
                          placeholder="Find a clothing type"
                          aria-label="Find a clothing type"
                          className="min-w-0 w-full bg-transparent outline-none text-sm"
                        />
                      </label>
                    )}
                    {/* Deal them one at a time instead of hunting the list.
                        Pricing twenty-eight items by opening each in turn is why
                        most shops price three and leave the rest. */}
                    <button
                      type="button"
                      data-guide="set-prices"
                      onClick={() => setRunThrough(true)}
                      className={`h-10 px-3 rounded-xl border border-primary/50 text-primary text-xs font-display font-black whitespace-nowrap ${config.garmentTypes.length > GARMENTS_SHOWN ? 'shrink-0' : 'w-full'}`}
                    >
                      Set prices one by one
                    </button>
                  </div>

                  {/* Name on the left, price on the right. Tap a name to rename
                      or remove it; type in the box to change the price. */}
                  {config.garmentTypes.map((garment, index) => {
                    const query = garmentSearch.trim().toLowerCase();
                    if (query ? !garment.toLowerCase().includes(query) : !showGarmentPrices && index >= GARMENTS_SHOWN) return null;
                    const explicit = getExplicitLaundryGarmentPrice(store, String(selectedService.id), garment);
                    const value = getLaundryGarmentPrice(store, selectedService, garment);
                    return (
                      <div key={garment} id={'laundry-garment-' + garment.toLowerCase().replace(/[^a-z0-9]+/g, '-')} className="px-4 py-2.5 flex items-center gap-3 border-t border-border">
                        <button type="button" onClick={() => beginGarmentRename(garment)} aria-label={`Edit ${garment}`} className="min-w-0 flex-1 text-left">
                          <p className="truncate text-sm font-bold">{garment}</p>
                          {explicit === null && <p className="text-[10px] text-amber-500 font-bold mt-0.5">Not set yet</p>}
                        </button>
                        <div className="flex items-center gap-1 rounded-xl border border-border bg-surface-2 px-3 h-10 w-28 shrink-0">
                          <span className="text-xs text-muted-foreground">₦</span>
                          <input
                            key={`${selectedService.id}:${garment}:${value}`}
                            defaultValue={String(value || '')}
                            onBlur={event => saveGarmentPrice(garment, event.target.value)}
                            inputMode="decimal"
                            aria-label={`${garment} price`}
                            className="min-w-0 w-full bg-transparent outline-none text-sm font-black text-right"
                            placeholder="0"
                          />
                        </div>
                      </div>
                    );
                  })}

                  {garmentSearch.trim() && !config.garmentTypes.some(garment => garment.toLowerCase().includes(garmentSearch.trim().toLowerCase())) && (
                    <p className="px-4 py-3 border-t border-border text-xs text-muted-foreground">No clothing type called "{garmentSearch.trim()}". Add it below.</p>
                  )}

                  {!garmentSearch.trim() && config.garmentTypes.length > GARMENTS_SHOWN && (
                    <button
                      type="button"
                      onClick={() => setShowGarmentPrices(current => !current)}
                      className="w-full h-11 border-t border-border text-xs font-display font-black text-muted-foreground flex items-center justify-center gap-1.5"
                    >
                      {showGarmentPrices ? 'Hide all' : 'Show all'}{showGarmentPrices ? '' : ` ${config.garmentTypes.length}`}
                      {showGarmentPrices ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                  )}
                </div>
              ) : (
                <p className="px-4 pb-4 text-xs text-muted-foreground">
                  The total comes from the {selectedPricing === 'per_kg' ? 'KG' : selectedPricing === 'per_load' ? 'load' : 'fixed'} price. To change it, tap <b className="text-foreground">⋯</b> then Edit. Clothing is still counted, so bundles can be told apart.
                </p>
              )}

              <button
                type="button"
                onClick={() => { setCustomGarment(garmentSearch.trim()); setCustomGarmentPrice(''); setAddingGarment(true); }}
                className="w-full h-12 border-t border-border text-sm font-display font-black text-primary flex items-center justify-center gap-1.5"
              >
                <Plus className="w-4 h-4" /> Add clothing type
              </button>
            </section>
          )}
        </>
      )}

      {/* Deposit at drop-off.
          A shop that takes nothing up front ends up storing clothes nobody
          comes back for. This is the owner's lever for that, and it only
          appears here — an attendant should not be able to lower it. It is
          set once, so it is one row at the bottom until it is opened. */}
      <section className="rounded-2xl border border-border bg-card text-left">
        <button type="button" onClick={() => setDepositOpen(current => !current)} aria-expanded={depositOpen} className="w-full p-4 flex items-center justify-between gap-3">
          <span className="font-display font-black text-sm">Deposit at drop-off</span>
          <span className="text-xs text-muted-foreground flex items-center gap-1">
            {Number(depositInput) > 0 ? `${Number(depositInput)}%` : 'None'}
            {depositOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
          </span>
        </button>
        {depositOpen && (
          <div className="px-4 pb-4 -mt-1">
            <div className="flex items-center gap-2">
              <input
                inputMode="numeric"
                value={depositInput}
                aria-label="Deposit percent"
                onChange={event => {
                  // Saved as it is typed, not on blur. A merchant who types the
                  // number and immediately taps another tab never blurs the
                  // field, and the setting was quietly lost.
                  const next = event.target.value.replace(/[^0-9]/g, '').slice(0, 3);
                  setDepositInput(next);
                  persist(setLaundryDepositRule(store, Number(next) || 0));
                }}
                className="w-20 h-10 px-3 rounded-xl bg-surface-2 border border-border text-sm text-center outline-none focus:border-primary"
              />
              <span className="font-black text-sm">%</span>
            </div>
            {/* The worked example only when there is something to work out. */}
            <p className="text-[11px] text-muted-foreground mt-1.5">
              {Number(depositInput) > 0
                ? `₦1,000 job → ₦${Math.ceil((1000 * (Number(depositInput) || 0)) / 100).toLocaleString()} up front`
                : 'No deposit taken.'}
            </p>
          </div>
        )}
      </section>

      {/* The service's options: turn off, edit, delete. */}
      {serviceMenu && selectedService && (
        <div className="fixed inset-0 z-[80] bg-black/60 flex items-end sm:items-center justify-center" onClick={() => setServiceMenu(false)}>
          <ScrollLock />
          <div role="dialog" aria-label={`${selectedService.name} options`} className="w-full max-w-sm rounded-t-3xl sm:rounded-3xl bg-background border border-border px-5 pb-5" onClick={event => event.stopPropagation()}>
            <SheetHandle onClose={() => setServiceMenu(false)} />
            <h3 className="font-display font-black text-lg mt-1 mb-1">{selectedService.name}</h3>
            <button
              type="button"
              onClick={() => { setServiceMenu(false); toggleService(selectedService); }}
              aria-label={`${selectedService.discontinued ? 'Enable' : 'Disable'} ${selectedService.name}`}
              className="w-full flex items-center gap-3 py-3 border-b border-border text-sm font-display font-bold text-left"
            >
              <Power className="w-4 h-4 text-primary" /> {selectedService.discontinued ? 'Turn on' : 'Turn off'}
            </button>
            <button
              type="button"
              onClick={() => { setServiceMenu(false); openEditService(selectedService); }}
              aria-label={`Edit ${selectedService.name}`}
              className="w-full flex items-center gap-3 py-3 border-b border-border text-sm font-display font-bold text-left"
            >
              <Pencil className="w-4 h-4 text-primary" /> Edit name, time and price
            </button>
            {/* Removing a service stays with the owner: a manager's phone can switch it off. */}
            {!store.staffDevice && <button onClick={() => removeService(selectedService)} aria-label={`Remove ${selectedService.name}`} className="w-full flex items-center gap-3 py-3 text-sm font-display font-bold text-left text-destructive"><Trash2 className="w-4 h-4" /> Delete</button>}
          </div>
        </div>
      )}

      {/* One clothing type: rename it, or take it off the list. */}
      {editingGarment && (() => {
        const garment = editingGarment;
        return (
          <div className="fixed inset-0 z-[80] bg-black/60 flex items-end sm:items-center justify-center" onClick={() => setEditingGarment(null)}>
            <ScrollLock />
            <div role="dialog" aria-label={garment} className="w-full max-w-sm rounded-t-3xl sm:rounded-3xl bg-background border border-border px-5 pb-5" onClick={event => event.stopPropagation()}>
              <SheetHandle onClose={() => setEditingGarment(null)} />
              <p className="text-[11px] uppercase text-primary font-black mt-1">Clothing type</p>
              <h3 className="font-display font-black text-lg">{garment}</h3>
              <label className="block mt-3 rounded-xl border border-border bg-surface-2 px-3 py-2">
                <span className="block text-[10px] text-muted-foreground">Name</span>
                <input
                  autoFocus
                  value={garmentNameDraft}
                  onChange={event => setGarmentNameDraft(event.target.value)}
                  onKeyDown={event => { if (event.key === 'Enter') saveGarmentName(); if (event.key === 'Escape') setEditingGarment(null); }}
                  aria-label={`Edit ${garment} name`}
                  className="w-full bg-transparent outline-none text-sm font-bold"
                />
              </label>
              <button type="button" onClick={saveGarmentName} aria-label={`Save ${garment} name`} className="mt-3 w-full h-11 rounded-xl bg-primary text-primary-foreground font-display font-black text-sm flex items-center justify-center gap-1.5">
                <Check className="w-4 h-4" /> Save name
              </button>
              <button type="button" onClick={() => removeGarment(garment)} aria-label={`Remove ${garment}`} className="mt-2 w-full h-11 rounded-xl border border-border text-destructive font-display font-bold text-sm flex items-center justify-center gap-1.5">
                <Trash2 className="w-4 h-4" /> Remove from price list
              </button>
            </div>
          </div>
        );
      })()}

      {/* A new clothing type, with room to type. It was two cramped boxes
          and a button that the chat bubble sat on top of. */}
      {addingGarment && (
        <div className="fixed inset-0 z-[80] bg-black/60 flex items-end sm:items-center justify-center" onClick={() => setAddingGarment(false)}>
          <ScrollLock />
          <div role="dialog" aria-label="Add clothing type" className="w-full max-w-sm rounded-t-3xl sm:rounded-3xl bg-background border border-border px-5 pb-5" onClick={event => event.stopPropagation()}>
            <SheetHandle onClose={() => setAddingGarment(false)} />
            <h3 className="font-display font-black text-lg mt-1">Add clothing type</h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">e.g. Agbada, Suit, Duvet, Jeans.</p>
            <label className="block mt-3 rounded-xl border border-border bg-surface-2 px-3 py-2">
              <span className="block text-[10px] text-muted-foreground">Name</span>
              <input autoFocus value={customGarment} onChange={event => setCustomGarment(event.target.value)} onKeyDown={event => event.key === 'Enter' && addGarment()} placeholder="Clothing type" className="w-full bg-transparent outline-none text-sm font-bold" />
            </label>
            {/* The price used to be a second trip: add the item, hunt for it
                in the grid, type the price there. */}
            <label className="block mt-2 rounded-xl border border-border bg-surface-2 px-3 py-2">
              <span className="block text-[10px] text-muted-foreground">Price</span>
              <span className="flex items-center gap-1">
                <span className="text-sm font-black">₦</span>
                <input
                  inputMode="numeric"
                  value={customGarmentPrice}
                  onChange={event => setCustomGarmentPrice(event.target.value.replace(/[^0-9]/g, ''))}
                  onKeyDown={event => event.key === 'Enter' && addGarment()}
                  placeholder="Price"
                  className="w-full min-w-0 bg-transparent text-sm font-bold outline-none"
                />
              </span>
            </label>
            <p className="text-[10px] text-muted-foreground mt-2">
              Leave the price blank to use each treatment's own price. How it is charged —
              per item, per kg or per load — is set on the treatment itself.
            </p>
            <button type="button" onClick={addGarment} className="mt-3 w-full h-11 rounded-xl bg-primary text-primary-foreground font-display font-black text-sm">Add</button>
          </div>
        </div>
      )}

      {showServiceForm && (
        <div className="fixed inset-0 z-[80] bg-black/60 flex items-end sm:items-center justify-center" onClick={() => setShowServiceForm(false)}><ScrollLock />
          <div className="w-full max-w-sm rounded-t-3xl sm:rounded-3xl bg-background border border-border p-5" onClick={event => event.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] uppercase text-primary font-black">Laundry treatment</p>
                <h3 className="font-display font-black text-lg mt-0.5">{editingServiceId ? 'Edit Service' : 'Add Service'}</h3>
              </div>
              <button onClick={() => setShowServiceForm(false)} className="p-2 rounded-xl bg-surface-2"><X className="w-4 h-4" /></button>
            </div>

            <div className="space-y-3 mt-4 text-left">
              <div>
                <label className="text-[10px] uppercase font-black text-muted-foreground">Service name</label>
                {/*
                  The four a laundry almost always offers, tappable.
                  Setup asked a shop to type its trade's standard services from
                  a blank box, which is slow on a phone and invites four shops
                  to write the same thing four ways. The field stays, because a
                  shop with its own service still needs it.
                */}
                {!editingServiceId && (
                  <div className="flex flex-wrap gap-1.5 mt-1">
                    {COMMON_LAUNDRY_SERVICES.map(preset => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setDraft(current => ({ ...current, name: preset }))}
                        className={`px-2.5 py-1.5 rounded-lg text-[11px] font-display font-bold border transition-colors ${
                          draft.name === preset ? 'bg-primary text-primary-foreground border-primary' : 'bg-surface-2 border-border text-muted-foreground'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                )}
                <input value={draft.name} onChange={event => setDraft(current => ({ ...current, name: event.target.value }))} placeholder="Or type your own" className="mt-1.5 w-full px-3.5 py-3 rounded-xl border border-border bg-surface-2 text-sm outline-none focus:border-primary" />
              </div>
              <div>
                <label className="text-[10px] uppercase font-black text-muted-foreground">How is this service charged?</label>
                <div className="grid grid-cols-3 gap-2 mt-1">
                  {([['per_piece', 'Per item'], ['per_kg', 'Per KG'], ['per_load', 'Per load']] as const).map(([id, label]) => (
                    <button key={id} type="button" onClick={() => setDraft(current => ({ ...current, pricing: id }))} className={`p-2.5 rounded-xl border text-xs font-bold ${draft.pricing === id ? 'border-primary bg-primary/10' : 'border-border bg-surface-2'}`}>{label}</button>
                  ))}
                </div>
              </div>
              <div>
                <label className="text-[10px] uppercase font-black text-muted-foreground">{draft.pricing === 'per_piece' ? 'What is your starting price?' : draft.pricing === 'per_kg' ? 'Price per KG' : 'Price per load'}</label>
                <div className="mt-1 flex items-center gap-2 px-3.5 py-3 rounded-xl border border-border bg-surface-2"><span className="text-sm text-muted-foreground">₦</span><input value={draft.defaultPrice} onChange={event => setDraft(current => ({ ...current, defaultPrice: event.target.value.replace(/[^0-9.]/g, '') }))} inputMode="decimal" placeholder="0" className="w-full bg-transparent outline-none text-sm font-black" /></div>
                {/* Said as a question with the answer under it, because "starting price"
            on its own reads like the price, and a shop that charges different
            amounts per garment needs to know this is only where they begin. */}
        {draft.pricing === 'per_piece' && (
          <p className="text-[10px] text-muted-foreground mt-1">
            {draft.defaultPrice.trim() && Number(draft.defaultPrice) > 0
              ? 'Every item starts at this price. Next you choose: the same for everything, or set each one.'
              : 'Leave it empty to start from the usual price for each item. You can change any of them.'}
          </p>
        )}
              </div>
              <div>
                <label className="text-[10px] uppercase font-black text-muted-foreground">Turnaround</label>
                <select value={draft.turnaround} onChange={event => setDraft(current => ({ ...current, turnaround: event.target.value }))} className="mt-1 w-full px-3.5 py-3 rounded-xl border border-border bg-surface-2 text-sm">{TURNAROUND_OPTIONS.map(option => <option key={option}>{option}</option>)}</select>
              </div>
            </div>

            <button onClick={saveService} className="mt-5 w-full py-3 rounded-xl bg-primary text-primary-foreground font-display font-black text-sm flex items-center justify-center gap-2"><Check className="w-4 h-4" /> Save Service</button>
          </div>
        </div>
      )}
    </div>
  );
}
