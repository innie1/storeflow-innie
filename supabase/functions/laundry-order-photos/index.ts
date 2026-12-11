import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const bucket = admin.storage.from('laundry-order-evidence');
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};
const MAX_BYTES = 786432;
const MAX_BODY = Math.ceil(MAX_BYTES * 4 / 3) + 4096;
const reply = (value: object) => Response.json(value, { headers: cors });

interface PhotoRequest {
  action: 'list' | 'upload' | 'delete';
  accessCode?: string;
  token?: string;
  deviceKey?: string;
  clientRef: string;
  purpose?: 'intake' | 'issue' | 'delivery';
  id?: string;
  takenAt?: string;
  jpeg?: string;
}

function decodeJpeg(jpeg: unknown): Uint8Array | null {
  if (typeof jpeg !== 'string' || jpeg.length > MAX_BODY || !/^[A-Za-z0-9+/]+={0,2}$/.test(jpeg)) return null;
  try {
    const bytes = Uint8Array.from(atob(jpeg), char => char.charCodeAt(0));
    return bytes.length >= 4 && bytes.length <= MAX_BYTES
      && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      && bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217 ? bytes : null;
  } catch { return null; }
}

/** True when the request carries the sign-in of the shop's owner or a member the owner added. */
async function signedInRunsShop(request: Request, accessCode: string): Promise<boolean> {
  const jwt = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return false;
  const { data: auth, error } = await admin.auth.getUser(jwt);
  if (error || !auth?.user) return false;
  const { data: profile } = await admin.from('profiles').select('id').eq('auth_user_id', auth.user.id).maybeSingle();
  if (!profile) return false;
  const { data: store } = await admin.from('stores').select('id, owner_id')
    .eq('access_code', accessCode.trim().toUpperCase()).maybeSingle();
  if (!store) return false;
  if (store.owner_id === profile.id) return true;
  const { data: member } = await admin.from('store_members').select('id')
    .eq('store_id', store.id).eq('profile_id', profile.id).maybeSingle();
  return Boolean(member);
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (request.method !== 'POST') return reply({ ok: false, error: 'invalid_action' });
  try {
    const reader = request.body?.getReader();
    if (!reader) return reply({ ok: false, error: 'invalid_request' });
    const decoder = new TextDecoder();
    let size = 0;
    let raw = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        return reply({ ok: false, error: 'photo_too_large' });
      }
      raw += decoder.decode(value, { stream: true });
    }
    const input: PhotoRequest = JSON.parse(raw + decoder.decode());
    if (typeof input?.clientRef !== 'string' || !input.clientRef || input.clientRef.length > 160) {
      return reply({ ok: false, error: 'invalid_order' });
    }
    // The access code alone is not enough: the counter must also be signed in
    // as the shop's owner, or as a member the owner added. Workers use their
    // pass instead, which the database checks itself.
    if (!input.token && input.accessCode && !(await signedInRunsShop(request, input.accessCode))) {
      return reply({ ok: false, error: 'not_allowed' });
    }
    const access = async (action: string) => {
      const { data, error } = await admin.rpc('laundry_photo_access', {
        p_action: action,
        p_payload: { clientRef: input.clientRef, id: input.id, purpose: input.purpose, takenAt: input.takenAt },
        p_access_code: input.accessCode || null, p_token: input.token || null, p_device_key: input.deviceKey || null,
      });
      return error || !data ? { ok: false, error: 'service_unavailable' } : data;
    };

    if (input.action === 'list') {
      const result = await access('list');
      if (!result.ok) return reply(result);
      const rows = (result.photos as { id: string; purpose: string; takenAt: string; path: string | null; canDelete: boolean; deleted: boolean }[])
        .filter(photo => (!input.purpose || input.purpose === photo.purpose) && (!input.id || input.id === photo.id));
      const photos = await Promise.all(rows.filter(photo => !photo.deleted).map(async ({ path, id, purpose, takenAt, canDelete }) => {
        const { data } = path ? await bucket.createSignedUrl(path, 300) : { data: null };
        return { id, purpose, takenAt, canDelete, url: data?.signedUrl || null };
      }));
      return reply({ ok: true, photos, deleted: rows.filter(photo => photo.deleted).map(photo => photo.id) });
    }

    if (input.action === 'delete') {
      const deleted = await access('delete');
      if (!deleted.ok) return reply(deleted);
      const { error } = await bucket.remove([deleted.path]);
      return reply(error ? { ok: false, error: 'service_unavailable' } : { ok: true });
    }

    if (input.action !== 'upload') return reply({ ok: false, error: 'invalid_action' });
    const bytes = decodeJpeg(input.jpeg);
    if (!bytes) return reply({ ok: false, error: 'invalid_photo' });
    const reserved = await access('reserve');
    if (!reserved.ok) return reply(reserved);
    if (reserved.ready) return reply({ ok: true });
    const { error } = await bucket.upload(reserved.path, bytes, { contentType: 'image/jpeg', upsert: false });
    if (error) {
      // A previous upload may have succeeded just before the phone lost its response.
      const exists = await bucket.info(reserved.path);
      if (exists.error || !exists.data) return reply({ ok: false, error: 'service_unavailable' });
    }
    const completed = await access('complete');
    if (completed.error === 'deleted') await bucket.remove([reserved.path]);
    return reply(completed.ok ? { ok: true } : { ok: false, error: completed.error });
  } catch {
    return reply({ ok: false, error: 'invalid_request' });
  }
});
