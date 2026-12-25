import { describe, expect, it } from 'vitest';
import { familyErrorMessage, matchReasons } from './familyService';

describe('familyErrorMessage', () => {
  it('maps each database error code to an actionable message', () => {
    expect(familyErrorMessage(new Error('REASON_REQUIRED'))).toBe('Give a reason of at least 10 characters.');
    expect(familyErrorMessage(new Error('ALREADY_LINKED'))).toBe('This guardian is already linked to the student.');
    expect(familyErrorMessage(new Error('PRIMARY_REQUIRED'))).toBe('Make another guardian the primary contact first.');
    expect(familyErrorMessage(new Error('GUARDIAN_EXISTS'))).toMatch(/link the existing guardian/);
    expect(familyErrorMessage(new Error('GUARDIAN_REQUIRED'))).toBe('A child needs a guardian.');
    expect(familyErrorMessage({ message: 'Not allowed' })).toBe('You do not have permission to change this family.');
  });

  it('keeps unknown messages and falls back when there is none', () => {
    expect(familyErrorMessage(new Error('Something else'))).toBe('Something else');
    expect(familyErrorMessage(null)).toBe('Unable to save. Please try again.');
  });
});

describe('matchReasons', () => {
  it('lists only the evidence that matched, in a stable order', () => {
    expect(matchReasons({ same_email: true, same_phone: false, same_name: true })).toEqual(['Same email', 'Same name']);
    expect(matchReasons({ same_email: false, same_phone: true, same_name: false })).toEqual(['Same phone number']);
    expect(matchReasons({ same_email: false, same_phone: false, same_name: false })).toEqual([]);
  });
});
