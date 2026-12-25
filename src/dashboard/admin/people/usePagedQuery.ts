import { useCallback, useEffect, useRef, useState } from 'react';

export type Paged<T> = { total: number; rows: T[] };
export type PagedState<T> =
  | { status: 'loading'; previous?: Paged<T> }
  | { status: 'error'; error: string; previous?: Paged<T> }
  | { status: 'ready'; page: Paged<T> };

/**
 * One server page at a time. `key` changes whenever filters, sort or page change; a response that arrives
 * after a newer request started is ignored, so the table never shows rows for filters no longer selected.
 */
export function usePagedQuery<T>(load: () => Promise<Paged<T>>, key: string) {
  const [state, setState] = useState<PagedState<T>>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const request = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    const id = ++request.current;
    setState((current) => ({ status: 'loading', previous: current.status === 'ready' ? current.page : current.previous }));
    loadRef.current()
      .then((page) => { if (id === request.current) setState({ status: 'ready', page }); })
      .catch((error: unknown) => {
        if (id !== request.current) return;
        if (import.meta.env.DEV) console.error('Paged list failed:', error);
        setState((current) => ({ status: 'error', error: error instanceof Error ? error.message : 'Unable to load records.', previous: current.status === 'ready' ? current.page : current.previous }));
      });
  }, [key, reloadKey]);

  const reload = useCallback(() => setReloadKey((value) => value + 1), []);
  const page = state.status === 'ready' ? state.page : state.previous;
  return { state, page, reload };
}
