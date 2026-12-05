import { useCatalogLabels } from './catalogLabels';

// Inline display of a program name or lead source in the dashboard language.
// Unknown and custom values render exactly as stored.
export function ProgramName({ id, name, fallback = 'Program not assigned' }: { id?: string | null; name?: string | null; fallback?: string }) {
  const { programLabel } = useCatalogLabels();
  return <>{programLabel(id, name || fallback)}</>;
}

export function SourceName({ code }: { code?: string | null }) {
  const { sourceLabel } = useCatalogLabels();
  return <>{sourceLabel(code || 'website')}</>;
}
