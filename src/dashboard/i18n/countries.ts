/**
 * Country names for display (Phase 4C, P3-F1). Leads store the country as free text, mostly English names
 * ("Egypt"). The stored value is never changed: a recognised name is shown in the page language, anything
 * else is shown exactly as stored.
 */
type Language = 'en' | 'ar';

const ALIASES: Record<string, string> = {
  uk: 'GB', 'u.k.': 'GB', 'great britain': 'GB', usa: 'US', 'u.s.': 'US', 'u.s.a.': 'US', us: 'US', america: 'US',
  uae: 'AE', 'u.a.e.': 'AE', emirates: 'AE', ksa: 'SA', saudi: 'SA', 'the netherlands': 'NL', holland: 'NL', turkey: 'TR', türkiye: 'TR',
};

const normalise = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');

let index: Map<string, string> | null = null;
let codes: string[] | null = null;

function regionNames(language: Language) {
  // machine-format: region names from the browser's own locale data, not interface text.
  return new Intl.DisplayNames([language], { type: 'region', fallback: 'none' });
}

/** Every ISO 3166 region code the browser can name (no fixed list to maintain). */
export function regionCodes(): string[] {
  if (codes) return codes;
  const english = regionNames('en');
  const found: string[] = [];
  for (let a = 65; a <= 90; a += 1) {
    for (let b = 65; b <= 90; b += 1) {
      const code = String.fromCharCode(a, b);
      if (['ZZ', 'EU', 'EZ', 'UN', 'QO', 'XA', 'XB'].includes(code)) continue;
      try {
        const name = english.of(code);
        if (name && name !== code) found.push(code);
      } catch {
        // Not a valid region code in this browser.
      }
    }
  }
  codes = found;
  return found;
}

function lookup(): Map<string, string> {
  if (index) return index;
  const map = new Map<string, string>(Object.entries(ALIASES));
  for (const language of ['en', 'ar'] as const) {
    const names = regionNames(language);
    for (const code of regionCodes()) {
      const name = names.of(code);
      if (name && !map.has(normalise(name))) map.set(normalise(name), code);
    }
  }
  index = map;
  return map;
}

/** ISO code for a stored country name, or null when it is not recognised. */
export function countryCode(stored: string | null | undefined): string | null {
  if (!stored || !stored.trim()) return null;
  const value = stored.trim();
  const alias = ALIASES[normalise(value)];
  if (alias) return alias;
  if (/^[A-Za-z]{2}$/.test(value) && regionCodes().includes(value.toUpperCase())) return value.toUpperCase();
  return lookup().get(normalise(value)) ?? null;
}

/** The country in the page language; unrecognised values are returned as stored. */
export function countryLabel(stored: string | null | undefined, language: Language): string {
  if (!stored) return '';
  const code = countryCode(stored);
  if (!code) return stored;
  return regionNames(language).of(code) ?? stored;
}

/** Choices for a country field: the value saved is the English name (what existing records use). */
export function countryOptions(language: Language): Array<{ value: string; label: string }> {
  const english = regionNames('en');
  const local = regionNames(language);
  const collator = new Intl.Collator(language);
  return regionCodes()
    .map((code) => ({ value: english.of(code) ?? code, label: local.of(code) ?? code }))
    .sort((a, b) => collator.compare(a.label, b.label));
}
