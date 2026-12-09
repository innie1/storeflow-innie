export interface PickupLine {
  garment: string;
  quantity: number;
}

export interface LaundryPickup {
  id: string;
  at: string;
  lines: PickupLine[];
  by?: string;
  collectedBy?: string;
}

export const pickupGarmentKey = (name: string) => name.trim().toLowerCase();
const positiveCount = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;

export function readLaundryPickups(value: unknown): LaundryPickup[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is LaundryPickup => entry && typeof entry.id === 'string'
    && Number.isFinite(Date.parse(entry.at)) && Array.isArray(entry.lines) && entry.lines.length > 0
    && entry.lines.every((line: PickupLine) => line && typeof line.garment === 'string'
      && pickupGarmentKey(line.garment) && positiveCount(line.quantity)));
}

/** Merge a retry or a second device's visit without counting a pickup twice. */
export function mergeLaundryPickups(...groups: LaundryPickup[][]): LaundryPickup[] {
  const byId = new Map<string, LaundryPickup>();
  for (const pickup of groups.flat()) byId.set(pickup.id, pickup);
  return [...byId.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function pickupPieces(garments: PickupLine[], pickups: LaundryPickup[]) {
  const counts = new Map<string, { garment: string; total: number; collected: number }>();
  for (const { garment, quantity } of garments) {
    const key = pickupGarmentKey(garment);
    if (!key || !positiveCount(quantity)) continue;
    const previous = counts.get(key);
    if (previous) previous.total += quantity;
    else counts.set(key, { garment: garment.trim(), total: quantity, collected: 0 });
  }
  for (const pickup of pickups) for (const line of pickup.lines) {
    const item = counts.get(pickupGarmentKey(line.garment));
    if (item) item.collected += line.quantity;
  }
  return [...counts.values()].map(line => ({ ...line, remaining: Math.max(0, line.total - line.collected) }));
}

export function canHandOverSome(garments: PickupLine[], pickups: LaundryPickup[], lines: PickupLine[]): boolean {
  const pieces = pickupPieces(garments, pickups);
  const remaining = new Map(pieces.map(line => [pickupGarmentKey(line.garment), line.remaining]));
  let selected = 0;
  for (const line of lines) {
    const key = pickupGarmentKey(line.garment);
    const available = remaining.get(key) || 0;
    if (!positiveCount(line.quantity) || line.quantity > available) return false;
    remaining.set(key, available - line.quantity);
    selected += line.quantity;
  }
  return selected > 0 && [...remaining.values()].some(quantity => quantity > 0);
}
