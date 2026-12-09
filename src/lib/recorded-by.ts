/**
 * Who put a record in.
 *
 * The actor's name and role were already passed into recordSale — and used
 * only to write a line in the activity log. Nothing was kept on the sale
 * itself, so once a shop had two people working there was no way to tell who
 * took which order, and no way to count what anyone had done.
 *
 * Stored as two flat fields rather than a nested object: records sync to
 * Supabase and go through JSON round-trips, and flat fields survive that
 * without anything having to know their shape.
 */

export interface RecordedBy {
  /** Who, as the shop would say the name. */
  recordedByName?: string;
  recordedById?: string;
  /** Their role at the time — a promotion later should not rewrite history. */
  recordedByRole?: string;
}

export interface ActorLike {
  id?: string;
  name?: string;
  role?: string;
}

/** The attribution fields for whoever is signed in, ready to spread onto a record. */
export function attribution(user: ActorLike | null | undefined): RecordedBy {
  const name = String(user?.name || '').trim();
  if (!name) return {};
  return {
    recordedByName: name,
    ...(user?.id ? { recordedById: user.id } : {}),
    recordedByRole: String(user?.role || '').trim() || undefined,
  };
}

/** The name to show against a record, or null when nothing was captured. */
export function recordedByLabel(record: RecordedBy | null | undefined): string | null {
  const name = String(record?.recordedByName || '').trim();
  return name || null;
}

/**
 * Everyone who appears on these records, for a filter.
 *
 * Sorted by how much they did, so the busiest person is first — that is the
 * order an owner scanning a day actually wants.
 */
export function contributors<T extends RecordedBy>(records: T[]): { name: string; count: number }[] {
  const tally = new Map<string, number>();
  for (const record of records || []) {
    const name = recordedByLabel(record);
    if (!name) continue;
    tally.set(name, (tally.get(name) || 0) + 1);
  }
  return [...tally.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** How many of these records carry no attribution at all. */
export function unattributedCount<T extends RecordedBy>(records: T[]): number {
  return (records || []).filter(record => !recordedByLabel(record)).length;
}

/**
 * Records made by one person.
 *
 * `null` means everyone. Records saved before attribution existed carry no
 * name; they are shown under "Not recorded" rather than quietly dropped,
 * because a filter that hides work without saying so is worse than no filter.
 */
export const UNATTRIBUTED = '__unattributed__';

export function byContributor<T extends RecordedBy>(records: T[], name: string | null): T[] {
  if (!name) return records || [];
  if (name === UNATTRIBUTED) return (records || []).filter(record => !recordedByLabel(record));
  return (records || []).filter(record => recordedByLabel(record) === name);
}
