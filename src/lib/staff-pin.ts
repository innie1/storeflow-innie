import type { StaffMember, StoreData } from '@/types/store';

/**
 * Staff PINs are kept as a one-way hash. The cloud makes the same hash
 * (supabase/migrations/20261211140000_staff_pin_hash.sql) and turns any plain
 * PIN that reaches it into one, so both ends must agree exactly.
 */
type Shop = Pick<StoreData, 'storeId' | 'accessCode'>;

export async function staffPinHash(store: Shop, pin: string): Promise<string> {
  const salt = String(store.storeId || '').trim() || String(store.accessCode || '');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`storeflow-staff-pin:${salt}:${pin.trim()}`));
  return 'v1$' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/** Does what was typed match this worker's PIN? A PIN not yet hashed still works. */
export async function staffPinMatches(store: Shop, member: Pick<StaffMember, 'pin' | 'pinHash'> | null | undefined, typed: string): Promise<boolean> {
  if (!member || !typed.trim()) return false;
  if (member.pinHash) return member.pinHash === await staffPinHash(store, typed);
  return !!member.pin && member.pin === typed.trim();
}
