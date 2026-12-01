// <noscript> tracking fallbacks cannot check the hostname, so only Vercel
// production builds keep them. Preview, development and builds without
// VERCEL_ENV (local, CI) leave them out.
export function stripPreviewTrackingNoscript(html: string, vercelEnv: string | undefined) {
  if (vercelEnv === 'production') return html;
  return html.replace(/\s*<!-- tracking-noscript:start[\s\S]*?<!-- tracking-noscript:end -->/, '');
}
