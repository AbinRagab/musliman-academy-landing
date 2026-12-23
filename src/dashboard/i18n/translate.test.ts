import { describe, expect, it } from 'vitest';
import { translate } from './translate';

describe('translate', () => {
  it('uses Arabic count grammar', () => {
    expect(translate('ar', '{{count}} minutes', { count: 1 })).toBe('دقيقة واحدة');
    expect(translate('ar', '{{count}} minutes', { count: 2 })).toBe('دقيقتان');
    expect(translate('ar', '{{count}} minutes', { count: 5 })).toBe('5 دقائق');
    expect(translate('ar', '{{count}} minutes', { count: 45 })).toBe('45 دقيقة');
    expect(translate('ar', '{{count}} students', { count: 12 })).toBe('12 طالبًا');
    expect(translate('ar', '{{count}} students', { count: 100 })).toBe('100 طالب');
  });

  it('is grammatical for 0, 1, 2, 3, 11 and 100 in Arabic (L3)', () => {
    const forms = [0, 1, 2, 3, 11, 100].map((count) => translate('ar', '{{count}} sessions left', { count }));
    expect(forms).toEqual(['متبقٍ 0 حصة', 'متبقٍ حصة واحدة', 'متبقٍ حصتان', 'متبقٍ 3 حصص', 'متبقٍ 11 حصة', 'متبقٍ 100 حصة']);
    const students = [0, 1, 2, 3, 11, 100].map((count) => translate('ar', '{{count}} students', { count }));
    expect(students).toEqual(['0 طالب', 'طالب واحد', 'طالبان', '3 طلاب', '11 طالبًا', '100 طالب']);
  });

  it('is grammatical for 0, 1 and 2 in English (L3)', () => {
    expect([0, 1, 2].map((count) => translate('en', '{{count}} sessions left', { count }))).toEqual(['0 sessions left', '1 session left', '2 sessions left']);
  });

  it('uses English singular forms', () => {
    expect(translate('en', '{{count}} minutes', { count: 1 })).toBe('1 minute');
    expect(translate('en', '{{count}} minutes', { count: 30 })).toBe('30 minutes');
    expect(translate('en', '{{count}} sessions since {{date}}', { count: '1', date: 'Dec 1' })).toBe('1 session since Dec 1');
  });

  it('falls back to the ordinary entry and replaces every parameter', () => {
    expect(translate('ar', '{{count}} records', { count: 30 })).toBe('30 سجل');
    expect(translate('en', 'Page {{current}} of {{total}}', { current: 2, total: 9 })).toBe('Page 2 of 9');
    expect(translate('en', 'Unknown text')).toBe('Unknown text');
  });
});
