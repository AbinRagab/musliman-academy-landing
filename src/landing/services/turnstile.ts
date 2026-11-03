// Cloudflare Turnstile for the public booking form, shared by the Vite app and the Next.js public site.
// The site key is public configuration (VITE_TURNSTILE_SITE_KEY or NEXT_PUBLIC_TURNSTILE_SITE_KEY); without
// one the widget is simply not rendered and the form submits exactly as before.

export const TURNSTILE_ACTION = 'submit_lead';
export const TURNSTILE_SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export type TurnstileRenderOptions = {
  sitekey: string;
  action?: string;
  language?: string;
  theme?: 'auto' | 'light' | 'dark';
  size?: 'normal' | 'flexible' | 'compact';
  'refresh-expired'?: 'auto' | 'manual' | 'never';
  'response-field'?: boolean;
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'timeout-callback'?: () => void;
  'error-callback'?: (errorCode: string) => void;
};

export type TurnstileApi = {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string | null | undefined;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const nextPublicTurnstileSiteKey =
  typeof process !== 'undefined' ? process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY : undefined;

export function getTurnstileSiteKey() {
  const value = import.meta.env?.VITE_TURNSTILE_SITE_KEY ?? nextPublicTurnstileSiteKey;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

let loading: Promise<TurnstileApi> | null = null;

// Loads the Turnstile script once per page. A failed load can be retried by a later widget.
export function loadTurnstile(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Turnstile needs a browser.'));
  }

  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }

  if (!loading) {
    loading = new Promise<TurnstileApi>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = TURNSTILE_SCRIPT_URL;
      script.async = true;
      script.dataset.turnstileLoader = 'true';
      script.onload = () => {
        if (window.turnstile) {
          resolve(window.turnstile);
        } else {
          reject(new Error('Turnstile script loaded without its API.'));
        }
      };
      script.onerror = () => reject(new Error('Turnstile script could not be loaded.'));
      document.head.appendChild(script);
    }).catch((error: unknown) => {
      loading = null;
      document.querySelectorAll('script[data-turnstile-loader]').forEach((element) => element.remove());
      throw error;
    });
  }

  return loading;
}

export function resetTurnstileLoaderForTests() {
  loading = null;
}
