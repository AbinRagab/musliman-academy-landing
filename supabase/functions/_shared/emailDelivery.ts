// Shared email delivery helpers: provider error classification, safe error
// text for administrators, HTML escaping and validated link origins. No Deno or
// network APIs, so the dashboard's Vitest suite can test it directly.

export type OutgoingEmail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo: string;
  idempotencyKey: string;
};

export class ProviderError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
  }
}

// Bad requests will fail the same way again; rate limits and server errors may not.
export function isPermanentFailure(error: unknown) {
  if (error instanceof ProviderError && typeof error.status === 'number') {
    return error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
  }
  return false;
}

// Errors are stored for administrators: no URLs, keys or tokens.
export function safeErrorMessage(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error ?? 'Unknown delivery error.');
  return raw
    .replace(/https?:\/\/\S+/gi, '[link removed]')
    .replace(/\b(re|sk|pk|key|token)_[A-Za-z0-9_-]{8,}\b/gi, '[secret removed]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [removed]')
    .slice(0, 300);
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const defaultSupportEmail = 'musliman.link@gmail.com';
export const defaultDashboardOrigin = 'https://www.muslimanacademy.com';

// Accept only an https origin with no path, query, user info or port.
export function resolveDashboardOrigin(value: string | undefined | null): string {
  const input = (value || defaultDashboardOrigin).trim();
  const message = 'The dashboard origin must be an https origin such as https://www.muslimanacademy.com.';
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error(message);
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new Error(message);
  }
  return url.origin;
}

export function resolveSupportEmail(value: string | undefined | null): string {
  const email = (value || defaultSupportEmail).trim();
  if (!/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email)) throw new Error('The support email must be a plain email address.');
  return email;
}
