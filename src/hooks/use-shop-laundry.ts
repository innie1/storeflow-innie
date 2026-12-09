import { useEffect, useState } from 'react';
import { SHOP_LAUNDRY_CHANGED_EVENT } from '@/lib/shop-laundry';
import { LAUNDRY_LOCAL_CHANGED_EVENT, LAUNDRY_SYNC_CHANGED_EVENT } from '@/lib/laundry-offline';

/**
 * A number that changes whenever the shop's cloud bundles arrive or change.
 *
 * Figures worked out once and remembered - `useMemo(..., [store])` - would
 * otherwise keep the count from before the cloud's bundles had loaded, since
 * those arrive without the shop itself changing. Add this to the memo's list.
 */
export function useShopLaundryVersion(includeLocal = false): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion(current => current + 1);
    window.addEventListener(SHOP_LAUNDRY_CHANGED_EVENT, bump);
    if (includeLocal) {
      window.addEventListener(LAUNDRY_LOCAL_CHANGED_EVENT, bump);
      window.addEventListener(LAUNDRY_SYNC_CHANGED_EVENT, bump);
    }
    return () => {
      window.removeEventListener(SHOP_LAUNDRY_CHANGED_EVENT, bump);
      if (includeLocal) {
        window.removeEventListener(LAUNDRY_LOCAL_CHANGED_EVENT, bump);
        window.removeEventListener(LAUNDRY_SYNC_CHANGED_EVENT, bump);
      }
    };
  }, [includeLocal]);
  return version;
}
