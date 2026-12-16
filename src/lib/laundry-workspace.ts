export type LaundryWorkspaceView = 'record' | 'records' | 'runs';

export const LAUNDRY_WORKSPACE_VIEW_STORAGE = 'storeflow-laundry-workspace-view';
/*
 * Which list to land on, when the caller knows.
 *
 * The day board on the home screen sends somebody here already knowing what
 * they tapped - "3 late" should open the late ones, not the whole book and a
 * hunt. Carried the same way the view is, so there is one mechanism for
 * "arrive at the workspace looking at something particular" rather than two.
 */
export const LAUNDRY_WORKSPACE_FILTER_STORAGE = 'storeflow-laundry-workspace-filter';
/** One job to find, typed into the search for the caller - a customer's bundle to take money for. */
export const LAUNDRY_WORKSPACE_SEARCH_STORAGE = 'storeflow-laundry-workspace-search';
export const LAUNDRY_INTAKE_OPEN_STORAGE = 'storeflow-open-laundry-intake';
export const LAUNDRY_INTAKE_OPEN_SIGNAL = 'storeflow:open-laundry-intake';

export function getLaundryActionView(label: string): LaundryWorkspaceView | null {
  if (label === 'Record Laundry') return 'record';
  if (label === 'Laundry Records') return 'records';
  return null;
}

export function resolveLaundryWorkspaceView(value: string | null | undefined): LaundryWorkspaceView {
  return value === 'record' ? 'record' : 'records';
}

export function requestLaundryWorkspace(view: LaundryWorkspaceView, filter?: string, search?: string): void {
  if (typeof window === 'undefined') return;
  if (search) window.sessionStorage.setItem(LAUNDRY_WORKSPACE_SEARCH_STORAGE, search);
  else window.sessionStorage.removeItem(LAUNDRY_WORKSPACE_SEARCH_STORAGE);
  window.sessionStorage.setItem(LAUNDRY_WORKSPACE_VIEW_STORAGE, view);
  if (filter) window.sessionStorage.setItem(LAUNDRY_WORKSPACE_FILTER_STORAGE, filter);
  else window.sessionStorage.removeItem(LAUNDRY_WORKSPACE_FILTER_STORAGE);
  if (view === 'record') {
    window.sessionStorage.setItem(LAUNDRY_INTAKE_OPEN_STORAGE, '1');
  } else {
    window.sessionStorage.removeItem(LAUNDRY_INTAKE_OPEN_STORAGE);
  }
  // Persist the intent so a newly mounted workspace can consume it via
  // consumeLaundryWorkspaceView(), and also broadcast immediately so a
  // workspace that is already mounted (kept alive in a hidden tab) switches
  // too — otherwise every Record Laundry / Laundry Records control would only
  // work on first mount instead of behaving identically everywhere.
  window.dispatchEvent(new CustomEvent(LAUNDRY_INTAKE_OPEN_SIGNAL, { detail: view }));
}

/** The list to open on, once. Cleared as it is read, like the view. */
export function consumeLaundryWorkspaceFilter(): string | null {
  if (typeof window === 'undefined') return null;
  const filter = window.sessionStorage.getItem(LAUNDRY_WORKSPACE_FILTER_STORAGE);
  window.sessionStorage.removeItem(LAUNDRY_WORKSPACE_FILTER_STORAGE);
  return filter;
}

/** The job to find, once. Cleared as it is read, like the list. */
export function consumeLaundryWorkspaceSearch(): string {
  if (typeof window === 'undefined') return '';
  const search = window.sessionStorage.getItem(LAUNDRY_WORKSPACE_SEARCH_STORAGE) || '';
  window.sessionStorage.removeItem(LAUNDRY_WORKSPACE_SEARCH_STORAGE);
  return search;
}

export function consumeLaundryWorkspaceView(): LaundryWorkspaceView {
  if (typeof window === 'undefined') return 'records';
  const view = resolveLaundryWorkspaceView(window.sessionStorage.getItem(LAUNDRY_WORKSPACE_VIEW_STORAGE));
  window.sessionStorage.removeItem(LAUNDRY_WORKSPACE_VIEW_STORAGE);
  return view;
}

export function parseLaundryRecordMetadata(order: any): Record<string, any> {
  const serviceMetadata = order?.service_metadata && typeof order.service_metadata === 'object'
    ? order.service_metadata
    : {};

  if (!order?.notes) return serviceMetadata;
  if (typeof order.notes === 'object') return { ...serviceMetadata, ...order.notes };

  try {
    const notes = JSON.parse(order.notes);
    return notes && typeof notes === 'object' ? { ...serviceMetadata, ...notes } : serviceMetadata;
  } catch {
    return { ...serviceMetadata, instructions: String(order.notes) };
  }
}

export function getLaundryRecordSearchText(order: any): string {
  const meta = parseLaundryRecordMetadata(order);
  const itemNames = (order?.order_items || []).map((item: any) => item?.item_name || item?.product_name || '').join(' ');
  // So "no bleach" finds every bundle that must not be bleached.
  const itemModifiers = (order?.order_items || [])
    .flatMap((item: any) => (Array.isArray(item?.metadata?.modifiers) ? item.metadata.modifiers : []))
    .join(' ');
  return [
    order?.order_number,
    order?.customer_name,
    order?.customer_phone,
    order?.status,
    meta?.service_name,
    meta?.garment_summary,
    meta?.tag_code,
    meta?.shelf_location,
    meta?.customer_address,
    meta?.wash_method_name,
    meta?.dry_method_name,
    itemNames,
    itemModifiers,
    meta?.run_address,
    meta?.run_landmark,
  ].filter(Boolean).join(' ').toLowerCase();
}
