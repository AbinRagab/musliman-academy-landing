// Google Tag Manager and the Meta Pixel belong to the academy's live accounts,
// so they run only on the live site. Previews, local builds and other aliases
// load no tracking scripts and send no events. index.html repeats this host in
// its inline loaders (it cannot import); trackingHost.test.ts keeps them equal.
export const productionTrackingHosts: readonly string[] = ['www.muslimanacademy.com'];

export function isProductionTrackingHost(hostname?: string) {
  const host = hostname ?? (typeof window === 'undefined' ? '' : window.location.hostname);
  return productionTrackingHosts.includes(host.toLowerCase());
}
