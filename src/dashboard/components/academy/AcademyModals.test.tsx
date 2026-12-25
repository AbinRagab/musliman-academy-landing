import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as ops from '../../services/academyOpsService';
import * as timetable from '../../services/timetableService';
import BookTrialModal from './BookTrialModal';
import EnrollLearnerModal from './EnrollLearnerModal';
import JoinSessionButton from './JoinSessionButton';
import SessionOutcomeModal from './SessionOutcomeModal';

vi.mock('../../../lib/supabaseClient', () => ({ supabase: null, isSupabaseConfigured: false, supabaseConfigMessage: '' }));
vi.mock('../../../shared/services/programsService', () => ({
  usePrograms: () => ({ loading: false, error: null, programs: [{ id: 'prog-1', name: 'Quran Reading', slug: 'quran-reading' }] }),
  fetchPrograms: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../services/academyOpsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/academyOpsService')>();
  return {
    ...actual,
    listTrialTeacherOptions: vi.fn(),
    bookTrialSession: vi.fn(),
    getLeadOperations: vi.fn(),
    enrollLearner: vi.fn(),
    joinClassSession: vi.fn(),
    recordSessionOutcome: vi.fn(),
  };
});

vi.mock('../../services/timetableService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/timetableService')>();
  return {
    ...actual,
    getTeacherSetupStatus: vi.fn().mockResolvedValue({ mode: 'prepare', missing: [] }),
    getLearnerSchedulingProfile: vi.fn().mockResolvedValue({ program_id: 'prog-1', teaching_language: 'ar' }),
  };
});

const mocked = vi.mocked(ops);
const mockedTimetable = vi.mocked(timetable);
const teacher = { id: 'teacher-1', profile_id: 'p', full_name: 'Teacher Bilal', gender: null, specialization: 'Quran', languages: ['Arabic'], availability: 'Weekdays', availability_json: {}, timezone: 'Asia/Riyadh', active_students: 3, upcoming_trials: 1 };
const lead = { id: 'lead-1', full_name: 'Sara Sibling', whatsapp: '+15550000005', country: 'Canada', student_age: '8', program_id: 'prog-1', programName: 'Quran Reading', email: null };

function fill(label: RegExp | string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe('academy booking and enrollment forms', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.listTrialTeacherOptions.mockResolvedValue([teacher]);
    mocked.getLeadOperations.mockResolvedValue({ lead_id: 'lead-1', email: null, converted_student_id: null, student_account_status: null, follow_up_owner: null, trials: [] });
  });

  it('submits a booking once with the same key, even on a double click', async () => {
    let resolve: (value: { trial_id: string; class_id: string; created: boolean }) => void = () => undefined;
    mocked.bookTrialSession.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const onBooked = vi.fn();
    render(<MemoryRouter><BookTrialModal lead={{ ...lead, preferred_time: 'Evenings' }} onClose={vi.fn()} onBooked={onBooked} /></MemoryRouter>);
    await screen.findByRole('option', { name: /Teacher Bilal/ });
    fill('Date', '2026-12-02');
    fill('Start time', '10:00');
    fill('Time zone of this time', 'America/New_York');
    const submit = screen.getByRole('button', { name: 'Book Trial' });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(mocked.bookTrialSession).toHaveBeenCalledTimes(1));
    expect(mocked.bookTrialSession.mock.calls[0][0]).toMatchObject({ teacherId: 'teacher-1', timezone: 'America/New_York', durationMinutes: 30 });
    expect(screen.getByText(/No meeting link yet/)).toBeInTheDocument();
    resolve({ trial_id: 't', class_id: 'c', created: true });
    await waitFor(() => expect(onBooked).toHaveBeenCalledWith({ trialId: 't', classId: 'c', created: true }));
  });

  it('shows a clear conflict instead of creating a second trial', async () => {
    mocked.bookTrialSession.mockRejectedValue({ message: 'TRIAL_ALREADY_BOOKED: This lead already has an upcoming trial. Reschedule it instead.', hint: 'trial-9' });
    render(<MemoryRouter><BookTrialModal lead={lead} onClose={vi.fn()} onBooked={vi.fn()} /></MemoryRouter>);
    await screen.findByRole('option', { name: /Teacher Bilal/ });
    fill('Date', '2026-12-02');
    fill('Start time', '10:00');
    fireEvent.click(screen.getByRole('button', { name: 'Book Trial' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This lead already has an upcoming trial.');
    expect(screen.getByRole('link', { name: 'Open Trial Classes' })).toBeInTheDocument();
  });

  it('enrolls a child with structured guardian details, schedule and package (guardian email included)', async () => {
    mocked.enrollLearner.mockResolvedValue({ student_id: 'student-1', created: true });
    const onEnrolled = vi.fn();
    render(<MemoryRouter><EnrollLearnerModal lead={lead} onClose={vi.fn()} onEnrolled={onEnrolled} /></MemoryRouter>);
    await screen.findByRole('option', { name: /Teacher Bilal/ });
    fill('Guardian name', 'Huda Parent');
    fill('Guardian email', 'family@example.test');
    fill('Approved level', 'Qaidah');
    fill('Start date', '2026-12-10');
    fill('Local start time', '17:00');
    fill('Agreed amount', '60');
    fill('Permanent teacher', 'teacher-1');
    fireEvent.click(screen.getByRole('button', { name: 'Enroll' }));
    await waitFor(() => expect(mocked.enrollLearner).toHaveBeenCalledTimes(1));
    const [leadId, , payload] = mocked.enrollLearner.mock.calls[0];
    expect(leadId).toBe('lead-1');
    expect(payload).toMatchObject({
      learner_type: 'child',
      guardian: { full_name: 'Huda Parent', email: 'family@example.test' },
      level: 'Qaidah',
      teacher_id: 'teacher-1',
      schedule: [{ dayOfWeek: 'Monday', startTime: '17:00', durationMinutes: 30 }],
      package: { amount: 60, currency: 'USD', payment_status: 'pending', sessions: 8 },
    });
    expect(await screen.findByRole('link', { name: 'Open Student Record' })).toHaveAttribute('href', '/dashboard/admin/students/student-1');
  });

  it('lets an adult enroll with their own details and no guardian', async () => {
    mocked.enrollLearner.mockResolvedValue({ student_id: 'student-2', created: true });
    render(<MemoryRouter><EnrollLearnerModal lead={{ ...lead, full_name: 'Adam Adult', student_age: '34' }} onClose={vi.fn()} onEnrolled={vi.fn()} /></MemoryRouter>);
    await screen.findByRole('option', { name: /Teacher Bilal/ });
    expect(screen.queryByLabelText('Guardian name')).not.toBeInTheDocument();
    fill('Student email', 'adam@example.test');
    fill('Approved level', 'A1');
    fill('Start date', '2026-12-10');
    fireEvent.click(screen.getByRole('button', { name: 'Enroll' }));
    await waitFor(() => expect(mocked.enrollLearner).toHaveBeenCalledTimes(1));
    expect(mocked.enrollLearner.mock.calls[0][2]).toMatchObject({ learner_type: 'adult', student_email: 'adam@example.test', guardian: undefined });
  });

  it('offers the trial teacher as an explicit choice, and "Assign later" sends no teacher (never the trial teacher)', async () => {
    mocked.getLeadOperations.mockResolvedValue({ lead_id: 'lead-1', email: null, converted_student_id: null, student_account_status: null, follow_up_owner: null,
      trials: [{ trial_id: 'trial-1', stage: 'awaiting_decision', teacher_id: 'teacher-2', teacher_name: 'Teacher Trial', recommended_level: 'A1' }] } as never);
    mocked.enrollLearner.mockResolvedValue({ student_id: 'student-3', created: true });
    render(<MemoryRouter><EnrollLearnerModal lead={{ ...lead, full_name: 'Adam Adult', student_age: '34' }} trialId="trial-1" onClose={vi.fn()} onEnrolled={vi.fn()} /></MemoryRouter>);
    const trialOption = await screen.findByRole('option', { name: 'Trial teacher: Teacher Trial' });
    expect((screen.getByLabelText('Permanent teacher') as HTMLSelectElement).value).toBe('teacher-2');
    expect(trialOption).toBeInTheDocument();
    fill('Permanent teacher', '');
    expect(screen.getByRole('option', { name: 'Assign later (no teacher yet)' })).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('The trial teacher is used only if you select them.');
    fill('Student email', 'adam@example.test');
    fill('Start date', '2026-12-10');
    fireEvent.click(screen.getByRole('button', { name: 'Enroll' }));
    await waitFor(() => expect(mocked.enrollLearner).toHaveBeenCalledTimes(1));
    const payload = mocked.enrollLearner.mock.calls[0][2] as Record<string, unknown>;
    expect(payload).toHaveProperty('teacher_id', null);
  });

  it('asks for a teacher before weekly classes when "Assign later" is chosen', async () => {
    render(<MemoryRouter><EnrollLearnerModal lead={{ ...lead, full_name: 'Adam Adult', student_age: '34' }} onClose={vi.fn()} onEnrolled={vi.fn()} /></MemoryRouter>);
    await screen.findByRole('option', { name: /Teacher Bilal/ });
    fill('Student email', 'adam@example.test');
    fill('Approved level', 'A1');
    fill('Start date', '2026-12-10');
    fill('Local start time', '17:00');
    expect(screen.getByText(/Still needed/)).toHaveTextContent('Permanent teacher (needed for weekly classes)');
    expect(screen.getByRole('button', { name: 'Enroll' })).toBeDisabled();
  });

  it('warns clearly, without blocking, when an incompletely set-up teacher is chosen in preparation mode', async () => {
    mockedTimetable.getTeacherSetupStatus.mockResolvedValue({ mode: 'prepare', missing: ['hours'] } as never);
    render(<MemoryRouter><EnrollLearnerModal lead={{ ...lead, full_name: 'Adam Adult', student_age: '34' }} onClose={vi.fn()} onEnrolled={vi.fn()} /></MemoryRouter>);
    await screen.findByRole('option', { name: /Teacher Bilal/ });
    fill('Permanent teacher', 'teacher-1');
    const warning = await screen.findByText('Warning: teacher onboarding incomplete');
    expect(warning.closest('[role="alert"]')).toHaveTextContent('this teacher will become the student\'s teacher');
    fill('Student email', 'adam@example.test');
    fill('Approved level', 'A1');
    fill('Start date', '2026-12-10');
    expect(screen.getByRole('button', { name: 'Enroll' })).toBeEnabled();
  });

  it('blocks an incompletely set-up teacher at enrolment once the scheduling rules are enforced', async () => {
    mockedTimetable.getTeacherSetupStatus.mockResolvedValue({ mode: 'enforced', missing: ['hours'] } as never);
    render(<MemoryRouter><EnrollLearnerModal lead={{ ...lead, full_name: 'Adam Adult', student_age: '34' }} onClose={vi.fn()} onEnrolled={vi.fn()} /></MemoryRouter>);
    await screen.findByRole('option', { name: /Teacher Bilal/ });
    fill('Permanent teacher', 'teacher-1');
    expect(await screen.findByText('Teacher onboarding incomplete')).toBeInTheDocument();
    fill('Student email', 'adam@example.test');
    fill('Approved level', 'A1');
    fill('Start date', '2026-12-10');
    expect(screen.getByRole('button', { name: 'Enroll' })).toBeDisabled();
  });

  it('opens an already-enrolled lead as its existing student record', async () => {
    mocked.getLeadOperations.mockResolvedValue({ lead_id: 'lead-1', email: null, converted_student_id: 'student-7', student_account_status: 'linked', follow_up_owner: null, trials: [] });
    render(<MemoryRouter><EnrollLearnerModal lead={lead} onClose={vi.fn()} onEnrolled={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText(/already enrolled/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Student Record' })).toHaveAttribute('href', '/dashboard/admin/students/student-7');
    expect(mocked.enrollLearner).not.toHaveBeenCalled();
  });
});

describe('Join button', () => {
  it('is not offered when the meeting link is missing', () => {
    render(<JoinSessionButton classId="c" status="scheduled" linkStatus="missing" joinOpensAt={new Date(Date.now() - 60000).toISOString()} joinClosesAt={new Date(Date.now() + 3600000).toISOString()} />);
    expect(screen.queryByRole('button', { name: 'Join' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Meeting link missing');
  });

  it('records the join on the server before opening the meeting', async () => {
    mocked.joinClassSession.mockResolvedValue('https://zoom.us/j/123');
    const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    render(<JoinSessionButton classId="class-1" status="scheduled" linkStatus="ready" joinOpensAt={new Date(Date.now() - 60000).toISOString()} joinClosesAt={new Date(Date.now() + 3600000).toISOString()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(tab.location.href).toBe('https://zoom.us/j/123'));
    expect(mocked.joinClassSession).toHaveBeenCalledWith('class-1');
    expect(tab.opener).toBeNull();
    open.mockRestore();
  });
});

describe('outcome correction', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saves the corrected outcome and shows a blocked package deduction until the admin closes it', async () => {
    mocked.recordSessionOutcome.mockResolvedValue({ status: 'completed', changed: true, package_status: 'blocked' });
    const onSaved = vi.fn();
    render(<SessionOutcomeModal classId="class-1" title="Class" sessionType="regular" durationMinutes={30} currentStatus="teacher_absent" mode="admin" onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'completed' } });
    fireEvent.change(screen.getByLabelText('Reason for this change'), { target: { value: 'Teacher joined late' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Outcome' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/package deduction is blocked/);
    expect(mocked.recordSessionOutcome).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('closes straight away when the deduction is not blocked', async () => {
    mocked.recordSessionOutcome.mockResolvedValue({ status: 'completed', changed: true, package_status: 'deducted' });
    const onSaved = vi.fn();
    render(<SessionOutcomeModal classId="class-1" title="Class" sessionType="regular" durationMinutes={30} mode="teacher" onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save Outcome' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
