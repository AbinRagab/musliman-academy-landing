// Test helper: resolves a request against vercel.json `routes` the way the tests rely on Vercel doing it.
// Routes before `handle: filesystem` are tried in order; a route applies when its `src` matches the path
// and every `has` host condition names the request's host. The config keeps host values as plain
// hostnames (checked by the tests), which read the same whether Vercel compares them exactly or as an
// anchored pattern.

export type HostCondition = { type: 'host'; value: string };

export type VercelRoute = {
  src?: string;
  dest?: string;
  status?: number;
  headers?: Record<string, string>;
  has?: HostCondition[];
  handle?: string;
};

export type ResolvedRoute = {
  index: number;
  destination: string;
  status?: number;
  headers?: Record<string, string>;
};

export const PRODUCTION_LANDING_HOSTS = ['www.muslimanacademy.com', 'musliman-academy-landing.vercel.app'] as const;

export const PUBLIC_SITE_ORIGIN = 'https://musliman-academy-public.vercel.app';

export function routesBeforeFilesystem(routes: VercelRoute[]) {
  const filesystemIndex = routes.findIndex((route) => route.handle === 'filesystem');
  return filesystemIndex === -1 ? routes : routes.slice(0, filesystemIndex);
}

export function resolveVercelRoute(routes: VercelRoute[], host: string, path: string): ResolvedRoute | undefined {
  const candidates = routesBeforeFilesystem(routes);
  for (let index = 0; index < candidates.length; index += 1) {
    const route = candidates[index];
    if (!route.src) continue;
    const pattern = new RegExp(route.src);
    if (!pattern.test(path)) continue;
    if (route.has && !route.has.every((condition) => condition.type === 'host' && condition.value === host)) continue;
    return {
      index,
      destination: route.dest ? path.replace(pattern, route.dest) : path,
      status: route.status,
      headers: route.headers,
    };
  }
  return undefined;
}
