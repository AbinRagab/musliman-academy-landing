import { useCallback, useEffect, useState } from 'react';
import { listMyAcademySessions, toAcademyError, type MySession } from '../services/academyOpsService';

export function useMySessions(daysBack = 7, daysAhead = 14) {
  const [sessions, setSessions] = useState<MySession[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    const now = Date.now();
    listMyAcademySessions(new Date(now - daysBack * 86400000), new Date(now + daysAhead * 86400000))
      .then((rows) => { setSessions(rows); setError(''); })
      .catch((loadError) => setError(toAcademyError(loadError).message));
  }, [daysBack, daysAhead]);
  useEffect(load, [load]);
  return { sessions, error, reload: load };
}
