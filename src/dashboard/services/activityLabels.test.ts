import { describe, expect, it } from 'vitest';
import { activityChannel, activityStatus, activityTitle, humanizeCode } from './activityLabels';

describe('activity labels', () => {
  it('never shows raw codes', () => {
    expect(activityTitle('teacher_warning_created')).toBe('Teacher warning recorded');
    expect(activityTitle('academy.trial_invitation')).toBe('Trial invitation');
    expect(activityTitle('some_new_event')).toBe('Some new event');
    expect(activityTitle(null)).toBe('Notification event');
    expect(activityChannel('in_app')).toBe('In-app');
    expect(activityStatus('failed')).toBe('Failed');
    expect(humanizeCode('academy.session_moved')).toBe('Session moved');
  });
});
