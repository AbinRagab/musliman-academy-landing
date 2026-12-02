import { describe, expect, it } from 'vitest';
import { bearerToken, deliveryBlockReason, isServiceRoleCaller, readDeliveryPolicy } from './deliveryPolicy.ts';

const serviceKey = 'service-role-key-0123456789';
const env = (values: Record<string, string>) => (name: string) => values[name];

describe('worker callers', () => {
  it('accepts only the exact service role key as a bearer token', () => {
    expect(isServiceRoleCaller(`Bearer ${serviceKey}`, serviceKey)).toBe(true);
    expect(isServiceRoleCaller(`bearer ${serviceKey}`, serviceKey)).toBe(true);
  });

  it('refuses the anon key, user sessions, missing headers and an unset key', () => {
    expect(isServiceRoleCaller('Bearer anon-key-0123456789abcd', serviceKey)).toBe(false);
    expect(isServiceRoleCaller('Bearer eyJ.user.session', serviceKey)).toBe(false);
    expect(isServiceRoleCaller(`Bearer ${serviceKey}x`, serviceKey)).toBe(false);
    expect(isServiceRoleCaller(serviceKey, serviceKey)).toBe(false);
    expect(isServiceRoleCaller(null, serviceKey)).toBe(false);
    expect(isServiceRoleCaller('Bearer ', '')).toBe(false);
    expect(isServiceRoleCaller('Bearer x', undefined)).toBe(false);
  });

  it('reads a single bearer token', () => {
    expect(bearerToken('Bearer abc')).toBe('abc');
    expect(bearerToken('Bearer a b')).toBe('');
    expect(bearerToken('Basic abc')).toBe('');
  });
});

describe('delivery allowlist', () => {
  const allowlist = readDeliveryPolicy(env({ ACADEMY_EMAIL_DELIVERY: 'allowlist', ACADEMY_EMAIL_ALLOWLIST: ' Staff@Example.test , not-an-email' }));

  it('parses the mode and keeps only valid, lower-cased addresses', () => {
    expect(allowlist).toEqual({ academyMode: 'allowlist', allowlist: ['staff@example.test'] });
    expect(readDeliveryPolicy(env({})).academyMode).toBe('disabled');
    expect(readDeliveryPolicy(env({ ACADEMY_EMAIL_DELIVERY: 'yes' })).academyMode).toBe('disabled');
  });

  it('in allowlist mode sends email only to allowlisted addresses and no WhatsApp', () => {
    expect(deliveryBlockReason(allowlist, 'email', 'STAFF@example.test ')).toBeNull();
    expect(deliveryBlockReason(allowlist, 'email', 'customer@example.test')).toMatch(/not on ACADEMY_EMAIL_ALLOWLIST/);
    expect(deliveryBlockReason(allowlist, 'email', '')).toMatch(/not on/);
    expect(deliveryBlockReason(allowlist, 'whatsapp', '+201000000000')).toMatch(/WhatsApp/);
  });

  it('an allowlist mode with no valid address blocks every email', () => {
    const empty = readDeliveryPolicy(env({ ACADEMY_EMAIL_DELIVERY: 'allowlist', ACADEMY_EMAIL_ALLOWLIST: '' }));
    expect(deliveryBlockReason(empty, 'email', 'staff@example.test')).not.toBeNull();
  });

  it('outside allowlist mode the guard does not restrict', () => {
    expect(deliveryBlockReason(readDeliveryPolicy(env({ ACADEMY_EMAIL_DELIVERY: 'enabled' })), 'email', 'a@b.test')).toBeNull();
  });
});
