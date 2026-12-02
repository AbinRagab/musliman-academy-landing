import { describe, expect, it, vi } from 'vitest';
import { bearerToken, deliveryBlockReason, isServiceRoleCaller, readDeliveryPolicy } from './deliveryPolicy.ts';

const serviceKey = 'service-role-key-0123456789';
const vars = (values: Record<string, string>) => (name: string) => values[name];

const jwt = (role: string) => `eyJhbGciOiJIUzI1NiJ9.${btoa(JSON.stringify({ role, ref: 'proj' })).replace(/=+$/, '')}.signature`;
function env(status: number | 'error' = 404) {
  const fetch = vi.fn(async () => {
    if (status === 'error') throw new Error('network');
    return new Response(null, { status });
  });
  return { supabaseUrl: 'https://proj.supabase.co', serviceRoleKey: serviceKey, secretKeysJson: JSON.stringify({ default: 'sb_secret_other' }), fetch };
}

describe('worker callers', () => {
  it("accepts the function's own service role key and its secret keys without a network call", async () => {
    const e = env();
    expect(await isServiceRoleCaller(`Bearer ${serviceKey}`, e)).toBe(true);
    expect(await isServiceRoleCaller('bearer sb_secret_other', e)).toBe(true);
    expect(e.fetch).not.toHaveBeenCalled();
  });

  it('accepts a service-role JWT only when Auth confirms it', async () => {
    const ok = env(404);
    expect(await isServiceRoleCaller(`Bearer ${jwt('service_role')}`, ok)).toBe(true);
    expect(ok.fetch).toHaveBeenCalledWith('https://proj.supabase.co/auth/v1/admin/users/00000000-0000-0000-0000-000000000000', expect.anything());
    expect(await isServiceRoleCaller(`Bearer ${jwt('service_role')}`, env(401))).toBe(false);
    expect(await isServiceRoleCaller(`Bearer ${jwt('service_role')}`, env(403))).toBe(false);
    expect(await isServiceRoleCaller(`Bearer ${jwt('service_role')}`, env('error'))).toBe(false);
  });

  it('refuses the anon key, user sessions and malformed headers without a network call', async () => {
    const e = env();
    expect(await isServiceRoleCaller(`Bearer ${jwt('anon')}`, e)).toBe(false);
    expect(await isServiceRoleCaller(`Bearer ${jwt('authenticated')}`, e)).toBe(false);
    expect(await isServiceRoleCaller('Bearer not-a-key', e)).toBe(false);
    expect(await isServiceRoleCaller(`Bearer ${serviceKey}x`, e)).toBe(false);
    expect(await isServiceRoleCaller(serviceKey, e)).toBe(false);
    expect(await isServiceRoleCaller(null, e)).toBe(false);
    expect(await isServiceRoleCaller('Bearer ', { ...e, serviceRoleKey: '' })).toBe(false);
    expect(e.fetch).not.toHaveBeenCalled();
  });

  it('reads a single bearer token', () => {
    expect(bearerToken('Bearer abc')).toBe('abc');
    expect(bearerToken('Bearer a b')).toBe('');
    expect(bearerToken('Basic abc')).toBe('');
  });
});

describe('delivery allowlist', () => {
  const allowlist = readDeliveryPolicy(vars({ ACADEMY_EMAIL_DELIVERY: 'allowlist', ACADEMY_EMAIL_ALLOWLIST: ' Staff@Example.test , not-an-email' }));

  it('parses the mode and keeps only valid, lower-cased addresses', () => {
    expect(allowlist).toEqual({ academyMode: 'allowlist', allowlist: ['staff@example.test'] });
    expect(readDeliveryPolicy(vars({})).academyMode).toBe('disabled');
    expect(readDeliveryPolicy(vars({ ACADEMY_EMAIL_DELIVERY: 'yes' })).academyMode).toBe('disabled');
  });

  it('in allowlist mode sends email only to allowlisted addresses and no WhatsApp', () => {
    expect(deliveryBlockReason(allowlist, 'email', 'STAFF@example.test ')).toBeNull();
    expect(deliveryBlockReason(allowlist, 'email', 'customer@example.test')).toMatch(/not on ACADEMY_EMAIL_ALLOWLIST/);
    expect(deliveryBlockReason(allowlist, 'email', '')).toMatch(/not on/);
    expect(deliveryBlockReason(allowlist, 'whatsapp', '+201000000000')).toMatch(/WhatsApp/);
  });

  it('an allowlist mode with no valid address blocks every email', () => {
    const empty = readDeliveryPolicy(vars({ ACADEMY_EMAIL_DELIVERY: 'allowlist', ACADEMY_EMAIL_ALLOWLIST: '' }));
    expect(deliveryBlockReason(empty, 'email', 'staff@example.test')).not.toBeNull();
  });

  it('outside allowlist mode the guard does not restrict', () => {
    expect(deliveryBlockReason(readDeliveryPolicy(vars({ ACADEMY_EMAIL_DELIVERY: 'enabled' })), 'email', 'a@b.test')).toBeNull();
  });
});
