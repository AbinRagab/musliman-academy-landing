import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { loadTurnstile, TURNSTILE_ACTION } from './services/turnstile';

export type TurnstileHandle = {
  // The current token, waiting up to timeoutMs for one; undefined when there is none.
  getToken: (timeoutMs?: number) => Promise<string | undefined>;
  // Tokens are single-use: reset after every submission attempt that did not end the form.
  reset: () => void;
};

type TurnstileWidgetProps = {
  siteKey?: string;
  action?: string;
  className?: string;
};

const DEFAULT_WAIT_MS = 5000;

// Explicitly rendered Turnstile widget (Managed mode is chosen in the Cloudflare dashboard).
// Without a site key it renders nothing and getToken() resolves to undefined at once.
const TurnstileWidget = forwardRef<TurnstileHandle, TurnstileWidgetProps>(function TurnstileWidget(
  { siteKey, action = TURNSTILE_ACTION, className },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | undefined>(undefined);
  const tokenRef = useRef<string | undefined>(undefined);
  const unavailableRef = useRef(false);
  const waitersRef = useRef<Array<(token: string | undefined) => void>>([]);

  function settleWaiters(token: string | undefined) {
    const waiters = waitersRef.current;
    waitersRef.current = [];
    waiters.forEach((resolve) => resolve(token));
  }

  useEffect(() => {
    if (!siteKey || !containerRef.current) {
      return undefined;
    }

    let cancelled = false;
    unavailableRef.current = false;

    loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !containerRef.current) {
          return;
        }
        widgetIdRef.current = turnstile.render(containerRef.current, {
          sitekey: siteKey,
          action,
          language: 'auto',
          theme: 'auto',
          size: 'flexible',
          'refresh-expired': 'auto',
          // The token is read through the handle, not as a form field.
          'response-field': false,
          callback: (token) => {
            tokenRef.current = token;
            settleWaiters(token);
          },
          'expired-callback': () => {
            tokenRef.current = undefined;
          },
          'timeout-callback': () => {
            tokenRef.current = undefined;
          },
          'error-callback': () => {
            tokenRef.current = undefined;
          },
        }) ?? undefined;
      })
      .catch(() => {
        // Blocked or offline script: the form still submits without a token.
        if (!cancelled) {
          unavailableRef.current = true;
          settleWaiters(undefined);
        }
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && typeof window !== 'undefined') {
        window.turnstile?.remove(widgetIdRef.current);
      }
      widgetIdRef.current = undefined;
      tokenRef.current = undefined;
      settleWaiters(undefined);
    };
  }, [siteKey, action]);

  useImperativeHandle(ref, () => ({
    getToken(timeoutMs = DEFAULT_WAIT_MS) {
      if (!siteKey || unavailableRef.current) {
        return Promise.resolve(undefined);
      }
      if (tokenRef.current) {
        return Promise.resolve(tokenRef.current);
      }
      return new Promise<string | undefined>((resolve) => {
        const waiter = (token: string | undefined) => {
          clearTimeout(timer);
          resolve(token);
        };
        const timer = setTimeout(() => {
          waitersRef.current = waitersRef.current.filter((candidate) => candidate !== waiter);
          resolve(undefined);
        }, timeoutMs);
        waitersRef.current.push(waiter);
      });
    },
    reset() {
      tokenRef.current = undefined;
      if (widgetIdRef.current && typeof window !== 'undefined') {
        window.turnstile?.reset(widgetIdRef.current);
      }
    },
  }), [siteKey]);

  if (!siteKey) {
    return null;
  }

  return <div ref={containerRef} className={className} data-turnstile-widget="" />;
});

export default TurnstileWidget;
