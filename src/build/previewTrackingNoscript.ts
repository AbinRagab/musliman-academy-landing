// <noscript> tracking fallbacks cannot check the hostname, so Vercel preview
// and development builds leave them out. Production builds keep them unchanged.
export function stripPreviewTrackingNoscript(html: string, vercelEnv: string | undefined) {
  if (!vercelEnv || vercelEnv === 'production') return html;
  return html.replace(/\s*<!-- tracking-noscript:start[\s\S]*?<!-- tracking-noscript:end -->/, '');
}
