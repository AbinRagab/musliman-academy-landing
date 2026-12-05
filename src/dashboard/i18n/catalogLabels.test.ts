import { describe, expect, it } from 'vitest';
import { programLabelKey, sourceLabelKey } from './catalogLabels';

const catalog = [
  { id: 'p-reading', name: 'Quran Reading', slug: 'quran-reading' },
  { id: 'p-renamed', name: 'Tajweed for Sisters', slug: 'tajweed' },
  { id: 'p-custom', name: 'Weekend Circle', slug: 'weekend-circle' },
  { id: 'p-noslug', name: 'Hifz Club', slug: null },
];

describe('programLabelKey', () => {
  it('maps a known program by id to its canonical label key', () => {
    expect(programLabelKey(catalog, 'p-reading', 'Quran Reading')).toBe('Quran Reading');
    expect(programLabelKey(catalog, 'p-reading', null)).toBe('Quran Reading');
  });

  it('maps a known program by its stored name when no id is at hand', () => {
    expect(programLabelKey(catalog, null, 'quran reading ')).toBe('Quran Reading');
  });

  it('keeps a renamed program, an unknown slug and a free-text name as stored', () => {
    expect(programLabelKey(catalog, 'p-renamed', 'Tajweed for Sisters')).toBeNull();
    expect(programLabelKey(catalog, 'p-custom', 'Weekend Circle')).toBeNull();
    expect(programLabelKey(catalog, 'p-noslug', 'Hifz Club')).toBeNull();
    expect(programLabelKey(catalog, null, 'Something typed on the form')).toBeNull();
    expect(programLabelKey(catalog, 'missing-id', null)).toBeNull();
  });

  it('keeps a lead-specific program name that differs from the catalogue program', () => {
    expect(programLabelKey(catalog, 'p-reading', 'Quran Reading for my son')).toBeNull();
  });
});

describe('sourceLabelKey', () => {
  it('maps known source codes regardless of case', () => {
    expect(sourceLabelKey('website')).toBe('Website');
    expect(sourceLabelKey('Musliman Academy Website')).toBe('Website');
    expect(sourceLabelKey('Facebook')).toBe('Facebook');
    expect(sourceLabelKey('dashboard')).toBe('Added in dashboard');
  });

  it('returns null for unknown or empty codes so the stored value is shown', () => {
    expect(sourceLabelKey('partner-mosque')).toBeNull();
    expect(sourceLabelKey('')).toBeNull();
    expect(sourceLabelKey(null)).toBeNull();
  });
});
