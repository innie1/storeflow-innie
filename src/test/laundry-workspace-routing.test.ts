import { beforeEach, describe, expect, it } from 'vitest';
import { readSource } from './helpers/source';
import {
  LAUNDRY_INTAKE_OPEN_STORAGE,
  consumeLaundryWorkspaceView,
  getLaundryActionView,
  getLaundryRecordSearchText,
  requestLaundryWorkspace,
} from '@/lib/laundry-workspace';

describe('laundry workspace routing', () => {
  beforeEach(() => window.sessionStorage.clear());

  it('routes the two dashboard actions to different laundry views', () => {
    expect(getLaundryActionView('Record Laundry')).toBe('record');
    expect(getLaundryActionView('Laundry Records')).toBe('records');
    expect(getLaundryActionView('Services')).toBeNull();
  });

  it('opens intake only for Record Laundry and defaults records separately', () => {
    requestLaundryWorkspace('record');
    expect(window.sessionStorage.getItem(LAUNDRY_INTAKE_OPEN_STORAGE)).toBe('1');
    expect(consumeLaundryWorkspaceView()).toBe('record');

    requestLaundryWorkspace('records');
    expect(window.sessionStorage.getItem(LAUNDRY_INTAKE_OPEN_STORAGE)).toBeNull();
    expect(consumeLaundryWorkspaceView()).toBe('records');
  });

  it('makes handwritten tag, customer, service and garments searchable', () => {
    const searchText = getLaundryRecordSearchText({
      order_number: 'K7M2Q9',
      customer_name: 'Ada Obi',
      customer_phone: '08012345678',
      status: 'Accepted',
      notes: JSON.stringify({ service_name: 'Full Service', garment_summary: '2 Shirt, 1 Trouser', tag_code: 'K7M2Q9' }),
      order_items: [],
    });

    expect(searchText).toContain('k7m2q9');
    expect(searchText).toContain('ada obi');
    expect(searchText).toContain('full service');
    expect(searchText).toContain('trouser');
  });

  it('keeps the generic Orders component for online customer-app orders', () => {
    // Orders is the online customer-app inbox. Laundry gets its own surface;
    // it must never take over Orders.
    const source = readSource('src/components/Orders.tsx');
    expect(source).not.toContain("import LaundryWorkspace from '@/components/laundry/LaundryWorkspace';");
    expect(source).not.toContain('return <LaundryWorkspace');
  });

  it('mounts Laundry Records as a separate Index surface beside Orders', () => {
    const source = readSource('src/pages/Index.tsx');
    // Fetched when it is opened rather than imported at the top: every screen
    // being in the startup bundle is what made the app slow to open. The
    // workspace is still its own surface, on its own tab, beside Orders.
    expect(readSource('src/pages/screens.ts')).toContain("LaundryWorkspace: () => import('@/components/laundry/LaundryWorkspace')");
    expect(source).toContain("case 'orders':");
    expect(source).toContain("case 'laundry-records':");
    // currentUser rides along so every record taken in is stamped with who
    // took it; without it nothing on the record says who did the work.
    expect(source).toContain('<LaundryWorkspace store={store} orders={orders} onUpdate={setStore} currentUser={currentUser} onOpenPriceList=');
  });

  it('keeps Orders named Orders and adds a second Laundry Records main-menu tab', () => {
    const source = readSource('src/pages/Index.tsx');
    // Labeled "Intake" rather than "Laundry Records" in the nav -- the full
    // phrase truncated on the 6-tab bottom bar. The fuller name still appears
    // on the workspace screen itself and its quick-action entry points.
    expect(source).toContain("label: 'Intake'");
    // It used to be cast in with `as TabId` because it was not in that union,
    // which also kept it out of RENDERABLE_TABS — so the tab drew "That screen
    // isn't available" underneath the working screen. It is a real tab now.
    expect(source).toContain("id: 'laundry-records' as const");
    expect(source).not.toContain("'laundry-records' as TabId");
    expect(source).toContain("case 'laundry-records':");
  });

  it('declares businessTemplate before the Price List navigation uses it', () => {
    // The shell's state lives in its hook; the declaration has to come before
    // the tab list built from it there, or opening the app throws.
    const hook = readSource('src/pages/index/useIndexScreen.tsx');
    const declaration = hook.indexOf('const businessTemplate = getBusinessTemplate(store);');
    const usage = hook.indexOf('icon: businessTemplate.icon');

    expect(declaration).toBeGreaterThan(-1);
    expect(usage).toBeGreaterThan(declaration);
    expect(hook).toContain("businessType === 'laundry' ? 'Price List' : 'Services'");
    // The sidebar shows it, reading it from the hook's state.
    expect(readSource('src/pages/index/DesktopSidebar.tsx')).toContain('{businessTemplate.name}');
  });

  it('routes only laundry Services to the garment-by-service price list', () => {
    const source = readSource('src/components/Services.tsx');
    expect(source).toContain("import LaundryPricingSetup from '@/components/laundry/LaundryPricingSetup';");
    expect(source).toContain("=== 'laundry'");
    expect(source).toContain('<LaundryPricingSetup store={store} onUpdate={onUpdate} currentUser={currentUser} />');
  });
});
