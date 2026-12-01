import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stripPreviewTrackingNoscript } from '../../build/previewTrackingNoscript';
import { isProductionTrackingHost, productionTrackingHosts } from './trackingHost';

describe('production tracking hostname', () => {
  it('is only the live www hostname', () => {
    expect(productionTrackingHosts).toEqual(['www.muslimanacademy.com']);
    expect(isProductionTrackingHost('www.muslimanacademy.com')).toBe(true);
    expect(isProductionTrackingHost('WWW.MUSLIMANACADEMY.COM')).toBe(true);
    for (const host of [
      'muslimanacademy.com',
      'musliman-academy-public.vercel.app',
      'musliman-academy-public-ach58lk6q-abinragabs-projects.vercel.app',
      'musliman-academy-landing-git-feature-academy-operations-standalone-abinragabs-projects.vercel.app',
      'localhost',
      '127.0.0.1',
      'www.muslimanacademy.com.evil.example',
    ]) {
      expect(isProductionTrackingHost(host)).toBe(false);
    }
  });

  it('is the same host the dashboard shell checks before loading GTM and the Meta Pixel', () => {
    const html = readFileSync('index.html', 'utf8');
    const guards = html.match(/location\.hostname === '([^']+)'/g) || [];
    expect(guards).toHaveLength(2);
    expect(new Set(guards.map((guard) => guard.split("'")[1]))).toEqual(new Set(productionTrackingHosts));
    // Each guard wraps a loader: nothing loads before the check.
    expect(html.indexOf("location.hostname === 'www.muslimanacademy.com'")).toBeLessThan(html.indexOf('googletagmanager.com/gtm.js'));
    expect(html.lastIndexOf("location.hostname === 'www.muslimanacademy.com'")).toBeLessThan(html.indexOf("fbq('init'"));
  });

  it('keeps the noscript fallbacks only in Vercel production builds', () => {
    const html = readFileSync('index.html', 'utf8');
    for (const env of ['preview', 'development', undefined, '', 'Production']) {
      const built = stripPreviewTrackingNoscript(html, env);
      expect(built).not.toContain('facebook.com/tr');
      expect(built).not.toContain('googletagmanager.com/ns.html');
      expect(built).not.toContain('<noscript>');
      expect(built).toContain('<div id="root"></div>');
    }
    expect(stripPreviewTrackingNoscript(html, 'production')).toBe(html);
  });

  it('keeps every tracking fallback inside the strippable block', () => {
    const html = readFileSync('index.html', 'utf8');
    const start = html.indexOf('<!-- tracking-noscript:start');
    const end = html.indexOf('<!-- tracking-noscript:end -->');
    expect(start).toBeGreaterThan(-1);
    const outside = html.slice(0, start) + html.slice(end);
    expect(outside).not.toContain('<noscript>');
    expect(outside).not.toContain('facebook.com/tr');
    expect(outside).not.toContain('googletagmanager.com/ns.html');
  });
});
