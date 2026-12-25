import { act, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TurnstileWidget, { type TurnstileHandle } from './TurnstileWidget';
import { resetTurnstileLoaderForTests, TURNSTILE_SCRIPT_URL, type TurnstileApi, type TurnstileRenderOptions } from './services/turnstile';

// Cloudflare's always-passing test site key.
const TEST_SITE_KEY = '1x00000000000000000000AA';

function fakeTurnstile() {
  const widgets = new Map<string, TurnstileRenderOptions>();
  let sequence = 0;
  const api: TurnstileApi & { widgets: typeof widgets; last: () => TurnstileRenderOptions } = {
    widgets,
    last: () => Array.from(widgets.values()).at(-1) as TurnstileRenderOptions,
    render: vi.fn((_container: HTMLElement, options: TurnstileRenderOptions) => {
      sequence += 1;
      const id = `widget-${sequence}`;
      widgets.set(id, options);
      return id;
    }),
    reset: vi.fn(),
    remove: vi.fn((id?: string) => {
      if (id) widgets.delete(id);
    }),
  };
  return api;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  resetTurnstileLoaderForTests();
  document.querySelectorAll('script[data-turnstile-loader]').forEach((element) => element.remove());
});

afterEach(() => {
  delete window.turnstile;
  vi.useRealTimers();
});

describe('TurnstileWidget', () => {
  it('renders nothing and yields no token without a site key', async () => {
    const ref = createRef<TurnstileHandle>();
    const { container } = render(<TurnstileWidget ref={ref} />);
    expect(container).toBeEmptyDOMElement();
    await expect(ref.current?.getToken()).resolves.toBeUndefined();
    expect(document.querySelector('script[data-turnstile-loader]')).toBeNull();
  });

  it('renders explicitly with the site key, the submit_lead action and no hidden form field', async () => {
    const turnstile = fakeTurnstile();
    window.turnstile = turnstile;
    const { container } = render(<TurnstileWidget siteKey={TEST_SITE_KEY} />);
    await flush();
    expect(turnstile.render).toHaveBeenCalledTimes(1);
    expect(turnstile.render).toHaveBeenCalledWith(container.querySelector('[data-turnstile-widget]'), expect.objectContaining({
      sitekey: TEST_SITE_KEY,
      action: 'submit_lead',
      'refresh-expired': 'auto',
      'response-field': false,
    }));
  });

  it('returns the token once solved, and waits for a token still being solved', async () => {
    const turnstile = fakeTurnstile();
    window.turnstile = turnstile;
    const ref = createRef<TurnstileHandle>();
    render(<TurnstileWidget ref={ref} siteKey={TEST_SITE_KEY} />);
    await flush();

    const waiting = ref.current!.getToken();
    act(() => turnstile.last().callback?.('XXXX.DUMMY.TOKEN.XXXX'));
    await expect(waiting).resolves.toBe('XXXX.DUMMY.TOKEN.XXXX');
    await expect(ref.current!.getToken()).resolves.toBe('XXXX.DUMMY.TOKEN.XXXX');
  });

  it.each(['expired-callback', 'timeout-callback', 'error-callback'] as const)('drops the token on %s', async (event) => {
    vi.useFakeTimers();
    const turnstile = fakeTurnstile();
    window.turnstile = turnstile;
    const ref = createRef<TurnstileHandle>();
    render(<TurnstileWidget ref={ref} siteKey={TEST_SITE_KEY} />);
    await flush();
    act(() => turnstile.last().callback?.('first-token'));
    act(() => (turnstile.last()[event] as (code?: string) => void)?.('300030'));

    const pending = ref.current!.getToken(2000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await expect(pending).resolves.toBeUndefined();
  });

  it('a refreshed token after expiry is returned to a waiting submission', async () => {
    const turnstile = fakeTurnstile();
    window.turnstile = turnstile;
    const ref = createRef<TurnstileHandle>();
    render(<TurnstileWidget ref={ref} siteKey={TEST_SITE_KEY} />);
    await flush();
    act(() => turnstile.last().callback?.('first-token'));
    act(() => turnstile.last()['expired-callback']?.());
    const waiting = ref.current!.getToken();
    act(() => turnstile.last().callback?.('refreshed-token'));
    await expect(waiting).resolves.toBe('refreshed-token');
  });

  it('reset clears the spent token and resets the Cloudflare widget', async () => {
    vi.useFakeTimers();
    const turnstile = fakeTurnstile();
    window.turnstile = turnstile;
    const ref = createRef<TurnstileHandle>();
    render(<TurnstileWidget ref={ref} siteKey={TEST_SITE_KEY} />);
    await flush();
    act(() => turnstile.last().callback?.('spent-token'));
    act(() => ref.current!.reset());
    expect(turnstile.reset).toHaveBeenCalledWith('widget-1');
    const pending = ref.current!.getToken(1000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await expect(pending).resolves.toBeUndefined();
  });

  it('removes the widget on unmount and releases waiting submissions', async () => {
    const turnstile = fakeTurnstile();
    window.turnstile = turnstile;
    const ref = createRef<TurnstileHandle>();
    const { unmount } = render(<TurnstileWidget ref={ref} siteKey={TEST_SITE_KEY} />);
    await flush();
    const waiting = ref.current!.getToken();
    unmount();
    expect(turnstile.remove).toHaveBeenCalledWith('widget-1');
    await expect(waiting).resolves.toBeUndefined();
  });

  it('loads the Cloudflare script once, explicitly, for several widgets', async () => {
    render(<><TurnstileWidget siteKey={TEST_SITE_KEY} /><TurnstileWidget siteKey={TEST_SITE_KEY} /></>);
    const scripts = document.querySelectorAll<HTMLScriptElement>('script[data-turnstile-loader]');
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe(TURNSTILE_SCRIPT_URL);
    expect(scripts[0].src).toContain('render=explicit');

    const turnstile = fakeTurnstile();
    window.turnstile = turnstile;
    await act(async () => {
      scripts[0].onload?.(new Event('load'));
      await Promise.resolve();
    });
    expect(turnstile.render).toHaveBeenCalledTimes(2);
  });

  it('lets the form submit without a token when the script cannot load, and allows a later retry', async () => {
    const ref = createRef<TurnstileHandle>();
    const { unmount } = render(<TurnstileWidget ref={ref} siteKey={TEST_SITE_KEY} />);
    const script = document.querySelector<HTMLScriptElement>('script[data-turnstile-loader]')!;
    const waiting = ref.current!.getToken();
    await act(async () => {
      script.onerror?.(new Event('error'));
      await Promise.resolve();
      await Promise.resolve();
    });
    await expect(waiting).resolves.toBeUndefined();
    await expect(ref.current!.getToken()).resolves.toBeUndefined();
    expect(document.querySelector('script[data-turnstile-loader]')).toBeNull();
    unmount();

    render(<TurnstileWidget siteKey={TEST_SITE_KEY} />);
    expect(document.querySelectorAll('script[data-turnstile-loader]')).toHaveLength(1);
  });
});
