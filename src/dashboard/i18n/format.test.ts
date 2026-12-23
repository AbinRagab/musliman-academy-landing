import { describe, expect, it } from 'vitest';
import { formatDate, formatMoney, formatNumber, formatTime, plural } from './format';

const latinOnly = (s: string) => !/[٠-٩۰-۹]/.test(s);

describe('format', () => {
  it('keeps English dates as before (en-US)', () => {
    expect(formatDate('2026-12-27', undefined, 'en')).toBe('Dec 27, 2026');
  });

  it('uses Arabic month names with Latin digits', () => {
    const value = formatDate('2026-12-27', undefined, 'ar');
    expect(value).toContain('ديسمبر');
    expect(value).toContain('27');
    expect(latinOnly(value)).toBe(true);
  });

  it('uses ص/م for Arabic times, Latin digits', () => {
    const value = formatTime('2026-12-27T15:05:00Z', { hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Cairo' }, 'ar');
    expect(value).toMatch(/م/);
    expect(value).toContain('05');
    expect(latinOnly(value)).toBe(true);
  });

  it('formats numbers and money with Latin digits in both languages', () => {
    expect(formatNumber(12345.5, {}, 'ar')).toMatch(/12[,٬]345[.٫]5/);
    expect(latinOnly(formatNumber(12345.5, {}, 'ar'))).toBe(true);
    expect(formatMoney(1800, 'EGP', 'en').replace(/\s/g, ' ')).toBe('EGP 1,800.00');
    expect(latinOnly(formatMoney(1800, 'EGP', 'ar'))).toBe(true);
    expect(formatMoney(5, null, 'en')).toBe('5.00 (no currency)');
  });

  it('shows a dash for missing values', () => {
    expect(formatDate(null, undefined, 'en')).toBe('—');
    expect(formatNumber(undefined, {}, 'ar')).toBe('—');
  });
});

describe('plural', () => {
  const trials = {
    zero: 'لا توجد حصص تجريبية سابقة بانتظار النتيجة',
    one: 'حصة تجريبية سابقة واحدة بانتظار النتيجة',
    two: 'حصتان تجريبيتان سابقتان بانتظار النتيجة',
    few: '{{count}} حصص تجريبية سابقة بانتظار النتيجة',
    many: '{{count}} حصة تجريبية سابقة بانتظار النتيجة',
    other: '{{count}} حصة تجريبية سابقة بانتظار النتيجة',
  };
  it('chooses the Arabic form for 0, 1, 2, 3, 11, 100', () => {
    expect(plural(0, trials, 'ar')).toBe(trials.zero);
    expect(plural(1, trials, 'ar')).toBe(trials.one);
    expect(plural(2, trials, 'ar')).toBe(trials.two);
    expect(plural(3, trials, 'ar')).toBe('3 حصص تجريبية سابقة بانتظار النتيجة');
    expect(plural(11, trials, 'ar')).toBe('11 حصة تجريبية سابقة بانتظار النتيجة');
    expect(plural(100, trials, 'ar')).toBe('100 حصة تجريبية سابقة بانتظار النتيجة');
  });
  it('chooses the English form for 0, 1, 2', () => {
    const en = { one: '{{count}} past trial awaiting outcome', other: '{{count}} past trials awaiting outcome' };
    expect(plural(0, en, 'en')).toBe('0 past trials awaiting outcome');
    expect(plural(1, en, 'en')).toBe('1 past trial awaiting outcome');
    expect(plural(2, en, 'en')).toBe('2 past trials awaiting outcome');
  });
});
