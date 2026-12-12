// @vitest-environment node
import { transformSync } from 'esbuild';
import { beforeEach, describe, expect, it } from 'vitest';
import { readSource } from './helpers/source';

/*
 * The recovery-email function, run for real with a stand-in database and
 * mail service: who it will write to, what it puts in the mail, and how often.
 */

type Shop = { id: string; owner_id: string; store_id: string; data: { managerSettings?: { recoveryEmail?: string } } };
const SHOP: Shop = { id: 's1', owner_id: 'p1', store_id: 'SF-ABC123', data: { managerSettings: { recoveryEmail: 'Backup@Example.com' } } };
const USERS: Record<string, { id: string; email: string }> = { 'owner-jwt': { id: 'u1', email: 'owner@example.com' }, 'stranger-jwt': { id: 'u2', email: 'stranger@example.com' } };
const PROFILES: Record<string, string> = { u1: 'p1', u2: 'p2' };

let sent: Array<{ to: string[]; subject: string; html: string }>;
let counts: Record<string, number>;
let handler: (req: Request) => Promise<Response>;

function fakeAdmin() {
  const table = (name: string) => {
    const where: Record<string, unknown> = {};
    const q = {
      select: () => q,
      eq: (col: string, val: unknown) => { where[col] = val; return q; },
      maybeSingle: async () => {
        if (name === 'stores') return { data: where.store_id === SHOP.store_id ? SHOP : null };
        if (name === 'profiles') return { data: PROFILES[String(where.auth_user_id)] ? { id: PROFILES[String(where.auth_user_id)] } : null };
        return { data: null };
      },
    };
    return q;
  };
  return {
    from: table,
    auth: { getUser: async (jwt: string) => ({ data: { user: USERS[jwt] || null } }) },
    rpc: async (_fn: string, a: { p_scope: string; p_key: string; p_max_attempts: number }) => {
      const k = `${a.p_scope}:${a.p_key}`;
      counts[k] = (counts[k] || 0) + 1;
      return { error: counts[k] > a.p_max_attempts ? { message: 'Too many requests' } : null };
    },
  };
}

beforeEach(() => {
  sent = [];
  counts = {};
  const source = readSource('supabase/functions/send-account-recovery-email/index.ts').replace(/^import .*$/gm, '');
  const code = transformSync(source, { loader: 'ts', format: 'cjs' }).code;
  const Deno = { env: { get: (k: string) => ({ RESEND_API_KEY: 'key', SUPABASE_URL: 'x', SUPABASE_SERVICE_ROLE_KEY: 'y' } as Record<string, string>)[k] }, serve: (fn: typeof handler) => { handler = fn; } };
  const fetch = async (_url: string, init: { body: string }) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: 'mail-1' }), { status: 200 }); };
  new Function('createClient', 'Deno', 'fetch', code)(() => fakeAdmin(), Deno, fetch);
});

const call = (body: Record<string, unknown>, jwt?: string, ip = '1.1.1.1') => handler(new Request('https://fn.test', {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(jwt ? { authorization: `Bearer ${jwt}` } : {}) },
}));

describe('who the recovery email can go to', () => {
  it('refuses a caller with no sign-in', async () => {
    expect((await call({ to: 'anyone@example.com', type: 'security_backup' })).status).toBe(403);
    expect(sent).toHaveLength(0);
  });

  it('refuses an address that is not the caller\'s own or their shop\'s', async () => {
    expect((await call({ to: 'victim@example.com', storeId: 'SF-ABC123', type: 'security_backup' }, 'owner-jwt')).status).toBe(403);
    expect((await call({ to: 'backup@example.com', storeId: 'SF-ABC123', type: 'security_backup' }, 'stranger-jwt')).status).toBe(403);
    expect(sent).toHaveLength(0);
  });

  it('sends to the signed-in owner, and to their shop\'s saved recovery address', async () => {
    expect((await call({ to: 'Owner@example.com', storeName: 'Clean', type: 'new_account' }, 'owner-jwt')).status).toBe(200);
    expect((await call({ to: 'backup@example.com', storeId: 'SF-ABC123', type: 'security_backup' }, 'owner-jwt')).status).toBe(200);
    expect(sent.map(m => m.to[0])).toEqual(['owner@example.com', 'backup@example.com']);
  });

  it('sends a verification code only to the shop\'s saved address, whatever address is asked for', async () => {
    expect((await call({ to: 'attacker@example.com', storeId: 'SF-ABC123', type: 'verification_code', code: '123456' })).status).toBe(200);
    expect(sent[0].to).toEqual(['backup@example.com']);
    expect((await call({ to: 'attacker@example.com', type: 'verification_code', code: '123456' })).status).toBe(403);
    expect((await call({ storeId: 'SF-ABC123', type: 'verification_code', code: '<b>hi</b>' })).status).toBe(400);
  });
});

describe('what goes in the email', () => {
  it('shows HTML in the shop name and other fields as plain text', async () => {
    await call({ to: 'owner@example.com', storeName: '<script>x</script>', recoveryQuestion: '"><img src=y>', type: 'new_account' }, 'owner-jwt');
    expect(sent[0].html).not.toContain('<script>');
    expect(sent[0].html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(sent[0].html).not.toContain('<img src=y>');
  });

  it('leaves out a link that is not the shop\'s own storefront', async () => {
    await call({ to: 'owner@example.com', storeUrl: 'https://evil.example/login', type: 'new_account' }, 'owner-jwt');
    expect(sent[0].html).not.toContain('evil.example');
    await call({ to: 'owner@example.com', storeUrl: 'https://storeflow-customer.vercel.app/s/SF-ABC123', type: 'new_account' }, 'owner-jwt');
    expect(sent[1].html).toContain('https://storeflow-customer.vercel.app/s/SF-ABC123');
  });
});

describe('how often', () => {
  it('stops after 5 emails an hour to one address, and 10 from one network address', async () => {
    for (let i = 0; i < 5; i++) expect((await call({ to: 'owner@example.com', type: 'new_account' }, 'owner-jwt')).status).toBe(200);
    expect((await call({ to: 'owner@example.com', type: 'new_account' }, 'owner-jwt')).status).toBe(429);
    counts = { 'recovery_email_ip:9.9.9.9': 10 };
    expect((await call({ storeId: 'SF-ABC123', type: 'verification_code', code: '123456' }, undefined, '9.9.9.9')).status).toBe(429);
    expect((await call({ storeId: 'SF-ABC123', type: 'verification_code', code: '123456' }, undefined, '8.8.8.8')).status).toBe(200);
  });
});
