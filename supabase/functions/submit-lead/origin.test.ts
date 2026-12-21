import { describe, expect, it } from 'vitest';
import { leadEnvironment, metaAllowed, sheetRelayAllowed } from '../_shared/leadEnvironment.ts';
import { checkRequestOrigin, parseOriginPolicy } from './origin.ts';

const PRODUCTION_ORIGINS = 'https://www.muslimanacademy.com,https://muslimanacademy.com';

describe('parseOriginPolicy', () => {
  it('accepts exact https origins and derives their hosts', () => {
    const policy = parseOriginPolicy(` ${PRODUCTION_ORIGINS} `, 'production');
    expect(policy).toEqual({
      ok: true,
      origins: ['https://www.muslimanacademy.com', 'https://muslimanacademy.com'],
      hosts: ['www.muslimanacademy.com', 'muslimanacademy.com'],
    });
  });

  it.each([
    ['unset', undefined],
    ['empty', ' , '],
    ['a wildcard', 'https://*.muslimanacademy.com'],
    ['a bare star', '*'],
    ['a path', 'https://www.muslimanacademy.com/en'],
    ['a trailing slash', 'https://www.muslimanacademy.com/'],
    ['a non-origin', 'www.muslimanacademy.com'],
    ['plain http', 'http://www.muslimanacademy.com'],
    ['localhost in production', 'https://localhost:3000'],
    ['http localhost in production', 'http://localhost:3000'],
    ['one bad entry among good ones', `${PRODUCTION_ORIGINS},https://*.vercel.app`],
  ])('fails closed on %s', (_label, value) => {
    expect(parseOriginPolicy(value, 'production').ok).toBe(false);
  });

  it('allows http localhost only outside production', () => {
    expect(parseOriginPolicy('http://localhost:3000,http://127.0.0.1:5173', 'local').ok).toBe(true);
    expect(parseOriginPolicy('http://localhost:3000', 'staging').ok).toBe(true);
    expect(parseOriginPolicy('http://localhost:3000', null).ok).toBe(true);
    expect(parseOriginPolicy('http://example.test', 'local').ok).toBe(false);
  });
});

describe('checkRequestOrigin', () => {
  const policy = parseOriginPolicy(PRODUCTION_ORIGINS, 'production') as Extract<ReturnType<typeof parseOriginPolicy>, { ok: true }>;
  const req = (headers: Record<string, string>) => new Request('https://project.supabase.co/functions/v1/submit-lead', { method: 'POST', headers });

  it('accepts an approved origin, with or without a same-origin Referer', () => {
    expect(checkRequestOrigin(req({ Origin: 'https://www.muslimanacademy.com' }), policy)).toEqual({ ok: true, origin: 'https://www.muslimanacademy.com', host: 'www.muslimanacademy.com' });
    expect(checkRequestOrigin(req({ Origin: 'https://www.muslimanacademy.com', Referer: 'https://www.muslimanacademy.com/ar?program=tajweed' }), policy).ok).toBe(true);
    expect(checkRequestOrigin(req({ Origin: 'HTTPS://WWW.MUSLIMANACADEMY.COM' }), policy).ok).toBe(true);
  });

  it.each([
    ['no Origin', {}, 'missing_origin'],
    ['an opaque Origin', { Origin: 'null' }, 'opaque_origin'],
    ['a landing preview', { Origin: 'https://musliman-academy-landing-git-feature-x-abinragabs-projects.vercel.app' }, 'origin_not_allowed'],
    ['a public-site preview', { Origin: 'https://musliman-academy-public-git-feature-x-abinragabs-projects.vercel.app' }, 'origin_not_allowed'],
    ['the public project alias', { Origin: 'https://musliman-academy-public.vercel.app' }, 'origin_not_allowed'],
    ['a look-alike', { Origin: 'https://www.muslimanacademy.com.evil.test' }, 'origin_not_allowed'],
    ['plain http', { Origin: 'http://www.muslimanacademy.com' }, 'origin_not_allowed'],
    ['another port', { Origin: 'https://www.muslimanacademy.com:8443' }, 'origin_not_allowed'],
    ['local development', { Origin: 'http://localhost:3000' }, 'origin_not_allowed'],
    ['a foreign Referer', { Origin: 'https://www.muslimanacademy.com', Referer: 'https://evil.example/page' }, 'referer_mismatch'],
    ['an unparsable Referer', { Origin: 'https://www.muslimanacademy.com', Referer: 'not a url' }, 'referer_mismatch'],
  ])('refuses %s', (_label, headers, reason) => {
    const result = checkRequestOrigin(req(headers as Record<string, string>), policy);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toBe(reason);
  });
});

describe('lead environment gate', () => {
  const env = (values: Record<string, string>) => (name: string) => values[name];
  it('runs Meta only in production, with no override', () => {
    expect(metaAllowed(env({ LEAD_ENVIRONMENT: 'production' }))).toBe(true);
    expect(metaAllowed(env({ LEAD_ENVIRONMENT: 'PRODUCTION ' }))).toBe(true);
    for (const value of ['staging', 'local', '', 'prod', 'live']) expect(metaAllowed(env({ LEAD_ENVIRONMENT: value }))).toBe(false);
    expect(metaAllowed(env({}))).toBe(false);
  });

  it('runs the Sheet relay in production, or elsewhere only when that environment opts in explicitly', () => {
    expect(sheetRelayAllowed(env({ LEAD_ENVIRONMENT: 'production' }))).toBe(true);
    expect(sheetRelayAllowed(env({ LEAD_ENVIRONMENT: 'staging' }))).toBe(false);
    expect(sheetRelayAllowed(env({ LEAD_ENVIRONMENT: 'staging', LEAD_SHEET_RELAY_ALLOW_NON_PRODUCTION: 'true' }))).toBe(true);
    expect(sheetRelayAllowed(env({ LEAD_SHEET_RELAY_ALLOW_NON_PRODUCTION: 'true' }))).toBe(false);
    expect(sheetRelayAllowed(env({ LEAD_ENVIRONMENT: 'staging', LEAD_SHEET_RELAY_ALLOW_NON_PRODUCTION: 'yes' }))).toBe(false);
  });

  it('reports an unknown value as configured but invalid', () => {
    expect(leadEnvironment(env({ LEAD_ENVIRONMENT: 'prod' }))).toEqual({ value: null, configured: true });
    expect(leadEnvironment(env({}))).toEqual({ value: null, configured: false });
  });
});
