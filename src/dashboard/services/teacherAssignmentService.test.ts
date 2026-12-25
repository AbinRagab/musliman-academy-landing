import { describe, expect, it } from 'vitest';
import { assignmentErrorMessage, ineligibleMessage, ineligibleReasonCodes, ONBOARDING_CODES, REASON_LABEL, SOURCE_LABEL } from './teacherAssignmentService';

describe('teacher assignment helpers', () => {
  it('names every reason the database can return', () => {
    for (const code of ['teacher_inactive', 'account', 'not_qualified', 'timezone', 'availability', 'outside_hours', 'schedule_conflict', 'student_context', 'not_found', 'time_off'] as const) {
      expect(REASON_LABEL[code]).toBeTruthy();
    }
    expect(Object.keys(SOURCE_LABEL).sort()).toEqual(['assignment', 'enrolment', 'other']);
  });

  it('treats only onboarding gaps as onboarding (not class-time problems)', () => {
    expect(ONBOARDING_CODES).toEqual(['teacher_inactive', 'account', 'timezone', 'availability']);
    expect(ONBOARDING_CODES).not.toContain('schedule_conflict');
    expect(ONBOARDING_CODES).not.toContain('not_qualified');
  });

  it('maps database errors to actionable messages', () => {
    expect(assignmentErrorMessage(new Error('REASON_REQUIRED: Give a reason'))).toBe('Give a reason of at least 10 characters.');
    expect(assignmentErrorMessage(new Error('NO_CHANGE: This teacher is already assigned.'))).toBe('This teacher is already assigned.');
    expect(assignmentErrorMessage(new Error('TEACHER_NOT_ELIGIBLE: availability'))).toMatch(/not eligible/);
    expect(assignmentErrorMessage(new Error('Not allowed.'))).toBe('You do not have permission to assign teachers.');
    expect(assignmentErrorMessage(null)).toBe('Unable to save. Please try again.');
  });

  it('reads the reason codes of a refusal from any path (enrolment, setup, schedule)', () => {
    expect(ineligibleReasonCodes(new Error('TEACHER_NOT_ELIGIBLE: account, availability'))).toEqual(['account', 'availability']);
    expect(ineligibleReasonCodes({ message: 'TEACHER_NOT_ELIGIBLE: schedule_conflict' })).toEqual(['schedule_conflict']);
    expect(ineligibleReasonCodes(new Error('Something else'))).toEqual([]);
  });

  it('builds one translated sentence with the reasons, or null for other errors', () => {
    const t = (key: string) => `[${key}]`;
    const text = ineligibleMessage(new Error('TEACHER_NOT_ELIGIBLE: availability'), t);
    expect(text).toContain('[This teacher cannot be newly assigned to this student]');
    expect(text).toContain('[Weekly availability missing]');
    expect(text).toContain('[Existing students and classes are not affected. Choose an eligible teacher.]');
    expect(ineligibleMessage(new Error('Network down'), t)).toBeNull();
  });
});
