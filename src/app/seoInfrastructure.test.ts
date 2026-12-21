import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { landingTeachers, teacherPlaceholders } from '../landing/data/siteData';
import { PRODUCTION_LANDING_HOSTS, PUBLIC_SITE_ORIGIN, resolveVercelRoute, type VercelRoute } from './vercelRoutes';

const root = process.cwd();

describe('SEO infrastructure', () => {
  const loadRoutes = () => {
    const config = JSON.parse(readFileSync(resolve(root, 'vercel.json'), 'utf8'));
    return { config, routes: config.routes as VercelRoute[] };
  };
  const origin = PUBLIC_SITE_ORIGIN;
  const PUBLIC_PATHS = ['/', '/en', '/ar', '/es', '/de', '/it', '/ur', '/tr', '/en/programs', '/ar/programs/quran-tajweed', '/de/teachers/mazin-yasser', '/_next/static/app.js', '/sitemap.xml', '/robots.txt', '/manifest.webmanifest', '/opengraph-image'];
  // Hosts that must never reach the production public site: Vercel previews of either project,
  // generated deployment URLs, the public project's own alias, look-alike and unknown hosts.
  const NON_PRODUCTION_HOSTS = [
    'musliman-academy-landing-git-fix-preview-public-routing-abinragabs-projects.vercel.app',
    'musliman-academy-landing-git-feature-f3c30d-abinragabs-projects.vercel.app',
    'musliman-academy-landing-a1b2c3d4e-abinragabs-projects.vercel.app',
    'musliman-academy-public.vercel.app',
    'www.muslimanacademy.com.evil.test',
    'preview.muslimanacademy.com',
    'localhost:4173',
  ];

  it('forwards public pages to the public site only on the production hosts, and keeps the dashboard local', () => {
    const { config, routes } = loadRoutes();
    expect(config.rewrites).toBeUndefined();
    expect(config.headers).toBeUndefined();
    expect(routes.findIndex((route) => route.handle === 'filesystem')).toBeGreaterThan(0);
    for (const host of PRODUCTION_LANDING_HOSTS) {
      for (const path of PUBLIC_PATHS) {
        const resolved = resolveVercelRoute(routes, host, path);
        expect(resolved?.destination, `${host}${path}`).toBe(origin + path);
        expect(resolved?.status).toBeUndefined();
      }
      // Localized homepages are canonical without a trailing slash.
      expect(resolveVercelRoute(routes, host, '/de/')?.destination).toBe(`${origin}/de`);
      expect(resolveVercelRoute(routes, host, '/fr')).toBeUndefined();
      for (const path of ['/assets/index.js', '/dashboard-other', '/unknown', '/index.htm', '/index.html.map']) {
        expect(resolveVercelRoute(routes, host, path), `${host}${path}`).toBeUndefined();
      }
    }
    for (const host of [...PRODUCTION_LANDING_HOSTS, ...NON_PRODUCTION_HOSTS]) {
      for (const path of ['/dashboard', '/dashboard/login', '/dashboard/admin/leads']) {
        const resolved = resolveVercelRoute(routes, host, path);
        expect(resolved?.destination).toBe('/index.html');
        expect(resolved?.headers).toEqual({ 'X-Robots-Tag': 'noindex, nofollow, noarchive' });
      }
    }
  });

  it('never forwards public pages from preview or unknown hosts; they get a no-index 404 notice instead', () => {
    const { routes } = loadRoutes();
    for (const host of NON_PRODUCTION_HOSTS) {
      for (const path of [...PUBLIC_PATHS, '/index.html', '/index.html/', '/de/', '/teacher-photos/mazin-yasser.jpg']) {
        const resolved = resolveVercelRoute(routes, host, path);
        expect(resolved?.destination, `${host}${path}`).toBe('/preview-public-site.html');
        expect(resolved?.destination.startsWith('https://')).toBe(false);
        expect(resolved?.status).toBe(404);
        expect(resolved?.headers).toEqual({ 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Cache-Control': 'no-store' });
      }
      // Paths the guard does not own keep the previous behaviour (Vite files or 404).
      for (const path of ['/assets/index.js', '/fr', '/unknown']) {
        expect(resolveVercelRoute(routes, host, path)).toBeUndefined();
      }
    }
    const notice = readFileSync(resolve(root, 'public/preview-public-site.html'), 'utf8');
    expect(notice).toMatch(/<meta name="robots" content="noindex, nofollow, noarchive"/);
    expect(notice).not.toMatch(/<script|<form|https?:\/\//i);
  });

  it('conditions every forward to the public site on one plain production hostname', () => {
    const { routes } = loadRoutes();
    const filesystemIndex = routes.findIndex((route) => route.handle === 'filesystem');
    const forwards = routes.filter((route) => route.dest?.startsWith('https://'));
    expect(forwards.length).toBe(7 * PRODUCTION_LANDING_HOSTS.length);
    for (const route of forwards) {
      expect(route.dest!.startsWith(`${origin}/`)).toBe(true);
      expect(route.has).toHaveLength(1);
      expect(route.has![0].type).toBe('host');
      // Plain hostnames only (letters, digits, dots, hyphens): no pattern syntax to misread.
      expect(route.has![0].value).toMatch(/^[a-z0-9.-]+$/);
      expect(PRODUCTION_LANDING_HOSTS).toContain(route.has![0].value as (typeof PRODUCTION_LANDING_HOSTS)[number]);
    }
    // Each production host gets the same seven forwards.
    for (const host of PRODUCTION_LANDING_HOSTS) {
      expect(forwards.filter((route) => route.has![0].value === host).map((route) => route.src))
        .toEqual(forwards.filter((route) => route.has![0].value === PRODUCTION_LANDING_HOSTS[0]).map((route) => route.src));
    }
    // The unconditional guard comes after every forward and before the Vite files.
    const guardIndex = routes.findIndex((route) => route.dest === '/preview-public-site.html');
    expect(guardIndex).toBeGreaterThan(Math.max(...forwards.map((route) => routes.indexOf(route))));
    expect(guardIndex).toBe(filesystemIndex - 1);
    expect(routes[guardIndex].has).toBeUndefined();
  });

  it('sends the old /index.html landing page to the public site root redirect on production hosts', () => {
    const { routes } = loadRoutes();
    const dashboardRule = routes.findIndex((route) => route.src?.startsWith('^/dashboard'));
    const filesystemIndex = routes.findIndex((route) => route.handle === 'filesystem');
    for (const host of PRODUCTION_LANDING_HOSTS) {
      const indexRule = resolveVercelRoute(routes, host, '/index.html')!;
      expect(resolveVercelRoute(routes, host, '/index.html/')?.index).toBe(indexRule.index);
      // The public root decides the language and keeps booking parameters, so
      // /index.html reuses it instead of a second copy of that logic.
      expect(indexRule.destination).toBe(`${origin}/`);
      // Before the Vite files, and after the dashboard rule, whose internal
      // rewrite to /index.html must keep serving the dashboard entry point.
      expect(indexRule.index).toBeGreaterThan(dashboardRule);
      expect(indexRule.index).toBeLessThan(filesystemIndex);
      for (const path of ['/dashboard', '/dashboard/login', '/dashboard/admin/leads']) {
        expect(resolveVercelRoute(routes, host, path)?.index).toBe(dashboardRule);
      }
    }
    expect(routes[dashboardRule].dest).toBe('/index.html');
  });

  it('forwards teacher portraits, which profile pages use as social images, on production hosts', () => {
    const { routes } = loadRoutes();
    for (const host of PRODUCTION_LANDING_HOSTS) {
      for (const { id } of landingTeachers.filter((teacher) => teacher.photo)) {
        expect(resolveVercelRoute(routes, host, `/teacher-photos/${id}.jpg`)?.destination).toBe(`${origin}/teacher-photos/${id}.jpg`);
      }
      // Placeholders for teachers without a verified portrait are served from this
      // deployment's own files, which both builds copy from `public/`.
      for (const { gender } of landingTeachers.filter((teacher) => !teacher.photo)) {
        const placeholder = teacherPlaceholders[gender];
        expect(resolveVercelRoute(routes, host, placeholder)).toBeUndefined();
        expect(readFileSync(resolve(root, `public${placeholder}`), 'utf8')).toContain('<svg');
      }
      // Only portrait-shaped file names are forwarded; nothing else under the
      // prefix reaches the public origin.
      for (const path of ['/teacher-photos', '/teacher-photos/', '/teacher-photos/mazin-yasser.png', '/teacher-photos/a/b.jpg', '/teacher-photos/Mazin-Yasser.jpg', '/teacher-photos/mazin-yasser.jpg/x', '/teacher-photosx/mazin-yasser.jpg']) {
        expect(resolveVercelRoute(routes, host, path)).toBeUndefined();
      }
    }
  });

  it('publishes only canonical, indexable URLs in the sitemap', () => {
    const sitemap = readFileSync(resolve(root, 'public/sitemap.xml'), 'utf8');

    expect(sitemap).toContain('<loc>https://www.muslimanacademy.com/</loc>');
    expect(sitemap).not.toContain('/dashboard');
  });

  it('does not include the ignored meta keywords tag', () => {
    const indexHtml = readFileSync(resolve(root, 'index.html'), 'utf8');

    expect(indexHtml).not.toMatch(/<meta\s+name=["']keywords["']/i);
  });

  // index.html is now only the dashboard entry point, so its initial HTML
  // agrees with the X-Robots-Tag header before the app updates the tags.
  it('marks the dashboard entry document noindex from the first byte', () => {
    const indexHtml = readFileSync(resolve(root, 'index.html'), 'utf8');
    for (const name of ['robots', 'googlebot']) {
      const tags = [...indexHtml.matchAll(new RegExp(`<meta\\s+name="${name}"\\s+content="([^"]*)"`, 'g'))].map(match => match[1]);
      expect(tags).toEqual(['noindex, nofollow, noarchive']);
    }
    expect(indexHtml).toContain('<link rel="canonical" href="https://www.muslimanacademy.com/dashboard/" />');
    expect(indexHtml).not.toMatch(/content="index/);
  });
});
