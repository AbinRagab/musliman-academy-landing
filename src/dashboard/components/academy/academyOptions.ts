// Shared option lists and small helpers for the academy screens.

export const declineReasons = [
  ['schedule', 'Schedule or timing'],
  ['price', 'Price'],
  ['not_ready', 'Not ready yet'],
  ['chose_other', 'Chose another option'],
  ['no_response', 'No response from family'],
  ['other', 'Other'],
] as const;

export const recommendationOptions = [
  ['enroll', 'Recommend enrollment'],
  ['enroll_other_program', 'Recommend a different program'],
  ['needs_follow_up', 'Needs follow-up'],
  ['not_suitable', 'Not suitable now'],
] as const;

// The learner a guardian chose on the dashboard (per-viewer convenience only).
export const selectedLearnerKey = 'musliman-selected-learner';

export function readSelectedLearner() {
  try {
    return window.localStorage.getItem(selectedLearnerKey);
  } catch {
    return null;
  }
}
