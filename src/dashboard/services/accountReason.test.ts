import { describe, expect, it } from 'vitest';
import { isMeaningfulAccountReason } from './accountReason';

describe('isMeaningfulAccountReason (same rule as the database)', () => {
  it.each([
    [null, false], ['', false], ['   ', false], ['short', false], ['xxxxxxxxxx', false], ['1234567890', false], ['ab ab ab ab ab', false],
    ['Family paused lessons', true], ['  Teacher on leave  ', true], ['تم إيقاف الحساب مؤقتا', true], ['استاد چھٹی پر ہے', true],
  ])('%j -> %s', (reason, expected) => {
    expect(isMeaningfulAccountReason(reason)).toBe(expected);
  });
});
