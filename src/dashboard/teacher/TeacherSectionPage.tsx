import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '../../components/Icon';
import ActionButton from '../components/ActionButton';
import DashboardActionMenu from '../components/DashboardActionMenu';
import DashboardPageHeader from '../components/DashboardPageHeader';
import DataTable, { type DataTableColumn } from '../components/DataTable';
import EvaluationCard from '../components/EvaluationCard';
import FilterBar from '../components/FilterBar';
import ProfilePanel from '../components/ProfilePanel';
import SectionCard from '../components/SectionCard';
import StatCard from '../components/StatCard';
import StatusBadge from '../components/StatusBadge';
import TeacherLinkingDebugPanel from '../components/TeacherLinkingDebugPanel';
import TeacherTrialCard from '../components/TeacherTrialCard';
import TrialFeedbackModal from '../components/TrialFeedbackModal';
import { getAcademyTodayDate } from '../services/dateUtils';
import Toast, { type ToastMessage } from '../components/Toast';
import { updateTeacherSessionCheckin, type TeacherCheckinAction } from '../services/teacherCheckinService';
import { submitTrialFeedback, updateTrialStatus, fetchTeacherTrials } from '../services/trialsService';
import {
  fetchTeacherOperationsData,
  markTeacherAttendance,
  saveTeacherClassReport,
  saveTeacherEvaluation,
  type TeacherClassRow as ClassRow,
  type TeacherEvaluationRow as EvaluationRow,
  type TeacherStudentRow as StudentRow,
} from '../services/teacherOperationsService';
import {
  fetchTeacherMessages,
  markTeacherMessageRead,
  sendTeacherMessage,
  type TeacherMessage,
} from '../services/teacherMessagesService';
import {
  fetchTeacherProfileData,
  requestAvailabilityUpdate,
  requestTeacherPasswordReset,
  saveTeacherProfileUpdate,
  saveTeacherSettings,
  type TeacherProfileData,
} from '../services/teacherProfileService';
import { DashboardText, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { ProgramName } from '../i18n/CatalogText';

type TeacherSection =
  | 'students'
  | 'free-trials'
  | 'schedule'
  | 'classes'
  | 'attendance'
  | 'evaluations'
  | 'reports'
  | 'messages'
  | 'profile'
  | 'settings';

type TrialRow = {
  id: string;
  lead: string;
  program: string;
  dateTime: string;
  status: string;
  adminOwner: string;
};

function notifyMissingMeeting(setToast: (toast: ToastMessage) => void) {
  setToast({ type: 'info', message: 'Meeting link is not available. Please contact the academy team.' });
}

function getScheduledStartAt(dateTime: string) {
  const normalized = dateTime.replace(/^Today\s+/i, new Date().toDateString() + ' ');
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

async function updateClassCheckin(classItem: ClassRow, action: TeacherCheckinAction, setToast: (toast: ToastMessage) => void) {
  if (classItem.isRecurringSchedule || classItem.id.startsWith('schedule:')) {
    setToast({ type: 'info', message: 'A concrete class record is required before check-in.' });
    return;
  }

  await updateTeacherSessionCheckin({
    classId: classItem.id,
    scheduledStartAt: classItem.scheduledStartAt || getScheduledStartAt(classItem.dateTime),
    action,
    notes: `${action} from teacher ${classItem.status.toLowerCase()} workflow`,
  });

  const messageByAction: Record<TeacherCheckinAction, string> = {
    ready: 'Teacher readiness recorded for this class.',
    joined: 'Join time recorded for this class.',
    live: 'Class marked live.',
    completed: 'Class ended. Please submit attendance and class report.',
  };

  setToast({ type: action === 'completed' ? 'info' : 'success', message: messageByAction[action] });
}

async function joinClass(classItem: ClassRow, setToast: (toast: ToastMessage) => void) {
  await updateClassCheckin(classItem, 'joined', setToast);

  if (classItem.meetingLink) {
    window.open(classItem.meetingLink, '_blank', 'noopener,noreferrer');
    return;
  }

  notifyMissingMeeting(setToast);
}

function TeacherEvaluationModal({ evaluation, onClose, onSubmit }: { evaluation: EvaluationRow; onClose: () => void; onSubmit: (formData: FormData) => void }) {
  const { t } = useDashboardLanguage();
  return (
    <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={`Evaluate ${evaluation.student}`}>
      <div className="dashboard-modal__panel dashboard-modal__panel--wide">
        <div className="dashboard-card__header">
          <div>
            <h2><DashboardText>Evaluate Student</DashboardText></h2>
            <p>{evaluation.student} - {evaluation.program}</p>
          </div>
          <button type="button" className="dashboard-icon-button" aria-label={t('Close evaluation')} onClick={onClose}><Icon name="x" /></button>
        </div>
        <form className="dashboard-form" onSubmit={(event) => { event.preventDefault(); onSubmit(new FormData(event.currentTarget)); }}>
          <div className="teacher-form-grid">
            <label><span><DashboardText>Student</DashboardText></span><input value={evaluation.student} readOnly /></label>
            <label><span><DashboardText>Related class</DashboardText></span><input value={evaluation.relatedClass} readOnly /></label>
            <label><span><DashboardText>Program</DashboardText></span><input value={evaluation.program} readOnly /></label>
            <label><span><DashboardText>Evaluation date</DashboardText></span><input type="date" defaultValue={getAcademyTodayDate()} readOnly /></label>
            <label><span><DashboardText>Reading accuracy</DashboardText></span><input name="recitationRating" type="range" min="1" max="5" defaultValue="4" /></label>
            <label><span><DashboardText>Tajweed</DashboardText></span><input name="tajweedRating" type="range" min="1" max="5" defaultValue="4" /></label>
            <label><span><DashboardText>Understanding</DashboardText></span><input name="understandingRating" type="range" min="1" max="5" defaultValue="4" /></label>
            <label><span><DashboardText>Behavior</DashboardText></span><input name="behaviorRating" type="range" min="1" max="5" defaultValue="4" /></label>
            <label className="teacher-form-grid__wide"><span><DashboardText>Strengths / progress notes</DashboardText></span><textarea name="progressNotes" rows={3} /></label>
            <label className="teacher-form-grid__wide"><span><DashboardText>Teacher recommendation</DashboardText></span><textarea name="recommendation" rows={3} /></label>
          </div>
          <div className="dashboard-form-actions">
            <ActionButton variant="secondary" disabled><DashboardText>Draft saving unavailable</DashboardText></ActionButton>
            <ActionButton type="submit" variant="copper"><DashboardText>Submit Evaluation</DashboardText></ActionButton>
          </div>
        </form>
      </div>
    </div>
  );
}

function ClassReportModal({ classItem, onClose, onSubmit }: { classItem: ClassRow; onClose: () => void; onSubmit: (formData: FormData) => void }) {
  const { t } = useDashboardLanguage();
  return (
    <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={`Report for ${classItem.student}`}>
      <div className="dashboard-modal__panel">
        <div className="dashboard-card__header">
          <div><h2><DashboardText>Add Class Report</DashboardText></h2><p>{classItem.student} - {classItem.dateTime}</p></div>
          <button type="button" className="dashboard-icon-button" aria-label={t('Close report')} onClick={onClose}><Icon name="x" /></button>
        </div>
        <form className="dashboard-form" onSubmit={(event) => { event.preventDefault(); onSubmit(new FormData(event.currentTarget)); }}>
          <label><span><DashboardText>Lesson covered</DashboardText></span><input name="lessonCovered" defaultValue={classItem.lessonCovered === 'Planned lesson' ? '' : classItem.lessonCovered} required /></label>
          <label><span><DashboardText>Homework assigned</DashboardText></span><textarea name="homework" rows={3} defaultValue={classItem.homeworkAssigned === 'Set after class' ? '' : classItem.homeworkAssigned} /></label>
          <label><span><DashboardText>Next lesson plan</DashboardText></span><textarea name="nextLessonPlan" rows={3} defaultValue="" /></label>
          <label><span><DashboardText>Class notes</DashboardText></span><textarea name="notes" rows={4} defaultValue={classItem.notes} /></label>
          <div className="dashboard-form-actions"><ActionButton type="submit" variant="copper"><DashboardText>Save Class Report</DashboardText></ActionButton><ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton></div>
        </form>
      </div>
    </div>
  );
}

function ClassDetailsModal({ classItem, onClose }: { classItem: ClassRow; onClose: () => void }) {
  const { t } = useDashboardLanguage();

  return (
    <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={`Class details for ${classItem.student}`}>
      <div className="dashboard-modal__panel">
        <div className="dashboard-card__header">
          <div><h2><DashboardText>Class Details</DashboardText></h2><p>{classItem.student} - {classItem.dateTime}</p></div>
          <button type="button" className="dashboard-icon-button" aria-label={t('Close class details')} onClick={onClose}><Icon name="x" /></button>
        </div>
        <div className="student-info-grid">
          <span><DashboardText>Program</DashboardText><strong>{classItem.program}</strong></span>
          <span><DashboardText>Status</DashboardText><strong><StatusBadge label={classItem.status} /></strong></span>
          <span><DashboardText>Platform</DashboardText><strong>{classItem.platform}</strong></span>
          <span><DashboardText>Attendance</DashboardText><strong>{classItem.attendanceStatus}</strong></span>
          <span><DashboardText>Lesson covered</DashboardText><strong>{classItem.lessonCovered || t('Not recorded yet')}</strong></span>
          <span><DashboardText>Homework</DashboardText><strong>{classItem.homeworkAssigned || t('No homework assigned')}</strong></span>
          <span><DashboardText>Report status</DashboardText><strong>{classItem.reportStatus}</strong></span>
          <span><DashboardText>Notes</DashboardText><strong>{classItem.notes || t('No notes recorded')}</strong></span>
        </div>
      </div>
    </div>
  );
}

function ComposeModal({
  students,
  classRows,
  selectedMessage,
  sending,
  onClose,
  onSubmit,
}: {
  students: StudentRow[];
  classRows: ClassRow[];
  selectedMessage?: TeacherMessage | null;
  sending: boolean;
  onClose: () => void;
  onSubmit: (formData: FormData) => void;
}) {
  const { t } = useDashboardLanguage();
  return (
    <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={t('New message')}>
      <div className="dashboard-modal__panel">
        <div className="dashboard-card__header">
          <div><h2><DashboardText>New Message</DashboardText></h2><p><DashboardText>Messages to parents are routed through the academy when direct messaging is restricted.</DashboardText></p></div>
          <button type="button" className="dashboard-icon-button" aria-label={t('Close message')} onClick={onClose}><Icon name="x" /></button>
        </div>
        <form className="dashboard-form" onSubmit={(event) => { event.preventDefault(); onSubmit(new FormData(event.currentTarget)); }}>
          <label><span><DashboardText>Route</DashboardText></span><select name="category" defaultValue={selectedMessage ? 'teacher_reply' : 'teacher_message'}><option value="teacher_message"><DashboardText>Message academy/admin</DashboardText></option><option value="parent_note_review"><DashboardText>Send parent note for admin review</DashboardText></option><option value="teacher_reply"><DashboardText>Reply</DashboardText></option></select></label>
          <label><span><DashboardText>Related student</DashboardText></span><select name="relatedStudentId" defaultValue={selectedMessage?.relatedStudentId || ''}><option value=""><DashboardText>None</DashboardText></option>{students.map((student) => <option key={student.id} value={student.id}>{student.student}</option>)}</select></label>
          <label><span><DashboardText>Related class</DashboardText></span><select name="relatedClassId" defaultValue={selectedMessage?.relatedClassId || ''}><option value=""><DashboardText>None</DashboardText></option>{classRows.map((classItem) => <option key={classItem.id} value={classItem.id}>{classItem.program} - {classItem.dateTime}</option>)}</select></label>
          <label><span><DashboardText>Subject</DashboardText></span><input name="subject" defaultValue={selectedMessage ? `Re: ${selectedMessage.subject.replace(/^Re:\s*/i, '')}` : ''} required /></label>
          <label><span><DashboardText>Message</DashboardText></span><textarea name="body" rows={5} required /></label>
          <div className="dashboard-form-actions"><ActionButton type="submit" variant="copper" disabled={sending}>{sending ? 'Sending' : 'Send Message'}</ActionButton><ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton></div>
        </form>
      </div>
    </div>
  );
}

export default function TeacherSectionPage({ section }: { section: TeacherSection }) {
  const navigate = useNavigate();
  const { t, language } = useDashboardLanguage();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [search, setSearch] = useState('');
  const [activeClassTab, setActiveClassTab] = useState('Today');
  const [evaluationModal, setEvaluationModal] = useState<EvaluationRow | null>(null);
  const [reportModal, setReportModal] = useState<ClassRow | null>(null);
  const [classDetails, setClassDetails] = useState<ClassRow | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [teacherTrials, setTeacherTrials] = useState<Array<Record<string, unknown>>>([]);
  const [trialFeedback, setTrialFeedback] = useState<Record<string, unknown> | null>(null);
  const [trialDetails, setTrialDetails] = useState<Record<string, unknown> | TrialRow | null>(null);
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [classRows, setClassRows] = useState<ClassRow[]>([]);
  const [evaluationRows, setEvaluationRows] = useState<EvaluationRow[]>([]);
  const [messageRows, setMessageRows] = useState<TeacherMessage[]>([]);
  const [selectedMessageId, setSelectedMessageId] = useState('');
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [teacherProfile, setTeacherProfile] = useState<TeacherProfileData | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [teacherPrefs, setTeacherPrefs] = useState<Record<string, boolean>>({});
  const [loadingOperations, setLoadingOperations] = useState(true);
  const [teacherContextError, setTeacherContextError] = useState<string | null>(null);
  const [selectedClassId, setSelectedClassId] = useState('');
  const [attendanceStatus, setAttendanceStatus] = useState<'present' | 'absent' | 'late' | 'excused'>('present');
  const [attendanceNotes, setAttendanceNotes] = useState('');
  const [savingAction, setSavingAction] = useState<string | null>(null);

  // Reload when the language changes: the service formats dates and times in the current language.
  useEffect(() => {
    loadTeacherOperations();

    if (section === 'free-trials' || section === 'reports') {
      loadTeacherTrials();
    }

    if (section === 'messages') {
      loadTeacherMessages();
    }

    if (section === 'profile' || section === 'settings') {
      loadTeacherProfile();
    }
  }, [section, language]);

  async function loadTeacherOperations() {
    setLoadingOperations(true);

    try {
      const data = await fetchTeacherOperationsData();
      setTeacherContextError(data.contextError || null);
      setStudents(data.students);
      setClassRows(data.classes);
      setEvaluationRows(data.evaluations);
      setSelectedClassId((current) => current || data.classes[0]?.id || '');
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Teacher operations fetch failed:', error);
      }
      setStudents([]);
      setClassRows([]);
      setEvaluationRows([]);
      setTeacherContextError('Unable to load teacher records. Please try again.');
    } finally {
      setLoadingOperations(false);
    }
  }

  async function loadTeacherTrials() {
    try {
      const trials = await fetchTeacherTrials();
      setTeacherTrials(trials as Array<Record<string, unknown>>);
    } catch (error) {
      if (import.meta.env.DEV) {
        console.error('Teacher trials fetch failed:', error);
      }
      setTeacherTrials([]);
    }
  }

  async function handleClassReportSubmit(classItem: ClassRow, formData: FormData) {
    setSavingAction(`report:${classItem.id}`);
    try {
      await saveTeacherClassReport({
        classId: classItem.id,
        lessonCovered: String(formData.get('lessonCovered') || ''),
        homework: String(formData.get('homework') || ''),
        nextLessonPlan: String(formData.get('nextLessonPlan') || ''),
        notes: String(formData.get('notes') || ''),
      });
      setReportModal(null);
      setToast({ type: 'success', message: 'Class report saved.' });
      await loadTeacherOperations();
    } catch (error) {
      setToast({ type: 'error', message: error instanceof Error ? error.message : 'Unable to save class report.' });
    } finally {
      setSavingAction(null);
    }
  }

  async function loadTeacherMessages() {
    setMessagesLoading(true);
    setMessagesError(null);
    try {
      const messages = await fetchTeacherMessages();
      setMessageRows(messages);
      setSelectedMessageId((current) => current || messages[0]?.id || '');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load messages.';
      setMessagesError(message);
      setMessageRows([]);
      if (import.meta.env.DEV) {
        console.error('Teacher messages failed:', error);
      }
    } finally {
      setMessagesLoading(false);
    }
  }

  async function selectTeacherMessage(message: TeacherMessage) {
    setSelectedMessageId(message.id);
    if (!message.unread) {
      return;
    }
    try {
      await markTeacherMessageRead(message.id);
      setMessageRows((current) => current.map((item) => item.id === message.id ? { ...item, unread: false } : item));
    } catch (error) {
      setToast({ type: 'error', message: error instanceof Error ? error.message : 'Unable to mark message read.' });
    }
  }

  async function handleTeacherMessageSubmit(formData: FormData) {
    setSavingAction('teacher-message');
    try {
      await sendTeacherMessage({
        subject: String(formData.get('subject') || ''),
        body: String(formData.get('body') || ''),
        relatedStudentId: String(formData.get('relatedStudentId') || '') || null,
        relatedClassId: String(formData.get('relatedClassId') || '') || null,
        category: String(formData.get('category') || 'teacher_message'),
      });
      setToast({ type: 'success', message: 'Message sent.' });
      setComposeOpen(false);
      await loadTeacherMessages();
    } catch (error) {
      setToast({ type: 'error', message: error instanceof Error ? error.message : 'Unable to send message.' });
    } finally {
      setSavingAction(null);
    }
  }

  async function loadTeacherProfile() {
    setProfileError(null);
    try {
      const profile = await fetchTeacherProfileData();
      setTeacherProfile(profile);
      setTeacherPrefs(profile.notificationPreferences);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load teacher profile.';
      setProfileError(message);
      if (import.meta.env.DEV) {
        console.error('Teacher profile failed:', error);
      }
    }
  }

  async function handleProfileSave(formData: FormData) {
    setSavingAction('teacher-profile');
    try {
      await saveTeacherProfileUpdate({
        bio: String(formData.get('bio') || ''),
        specialization: String(formData.get('specialization') || ''),
        languages: String(formData.get('languages') || '').split(',').map((item) => item.trim()).filter(Boolean),
      });
      setToast({ type: 'success', message: 'Profile saved.' });
      await loadTeacherProfile();
    } catch (error) {
      setToast({ type: 'error', message: error instanceof Error ? error.message : 'Unable to save profile.' });
    } finally {
      setSavingAction(null);
    }
  }

  async function handleSettingsSave(formData: FormData) {
    setSavingAction('teacher-settings');
    try {
      await saveTeacherSettings({
        timezone: String(formData.get('timezone') || 'Africa/Cairo'),
        language: String(formData.get('language') || 'English'),
        notificationPreferences: teacherPrefs,
      });
      setToast({ type: 'success', message: 'Teacher settings saved.' });
      await loadTeacherProfile();
    } catch (error) {
      setToast({ type: 'error', message: error instanceof Error ? error.message : 'Unable to save settings.' });
    } finally {
      setSavingAction(null);
    }
  }

  async function handlePasswordReset() {
    setSavingAction('teacher-password');
    try {
      await requestTeacherPasswordReset();
      setToast({ type: 'success', message: 'Password reset email sent.' });
    } catch (error) {
      setToast({ type: 'error', message: error instanceof Error ? error.message : 'Unable to send password reset.' });
    } finally {
      setSavingAction(null);
    }
  }

  async function handleAvailabilityRequest(formData: FormData) {
    setSavingAction('teacher-availability');
    try {
      await requestAvailabilityUpdate(String(formData.get('availabilityRequest') || ''));
      setToast({ type: 'success', message: 'Availability request sent to admin.' });
    } catch (error) {
      setToast({ type: 'error', message: error instanceof Error ? error.message : 'Unable to send availability request.' });
    } finally {
      setSavingAction(null);
    }
  }

  async function handleClassLifecycle(classItem: ClassRow, action: TeacherCheckinAction) {
    setSavingAction(`${action}:${classItem.id}`);
    try {
      await updateClassCheckin(classItem, action, setToast);
      await loadTeacherOperations();
    } catch (error) {
      setToast({ type: 'error', message: error instanceof Error ? error.message : `Unable to update class ${action} state.` });
    } finally {
      setSavingAction(null);
    }
  }

  async function handleJoinClass(classItem: ClassRow) {
    setSavingAction(`joined:${classItem.id}`);
    try {
      await joinClass(classItem, setToast);
      await loadTeacherOperations();
    } catch (error) {
      setToast({ type: 'error', message: error instanceof Error ? error.message : 'Unable to record class join.' });
    } finally {
      setSavingAction(null);
    }
  }

  async function handleEvaluationSubmit(evaluation: EvaluationRow, formData: FormData) {
    if (!evaluation.studentId) {
      setToast({ type: 'error', message: 'This evaluation is missing a student record.' });
      return;
    }
    if (!evaluation.classId) {
      setToast({ type: 'error', message: 'This evaluation is missing a class record.' });
      return;
    }

    setSavingAction(`evaluation:${evaluation.classId}`);
    try {
      await saveTeacherEvaluation({
        studentId: evaluation.studentId,
        classId: evaluation.classId,
        recitationRating: Number(formData.get('recitationRating') || 4),
        tajweedRating: Number(formData.get('tajweedRating') || 4),
        understandingRating: Number(formData.get('understandingRating') || 4),
        behaviorRating: Number(formData.get('behaviorRating') || 4),
        progressNotes: String(formData.get('progressNotes') || ''),
        recommendation: String(formData.get('recommendation') || ''),
      });
      setEvaluationModal(null);
      setToast({ type: 'success', message: 'Evaluation submitted.' });
      await loadTeacherOperations();
    } catch (error) {
      setToast({ type: 'error', message: error instanceof Error ? error.message : 'Unable to submit evaluation.' });
    } finally {
      setSavingAction(null);
    }
  }

  const titleBySection: Record<TeacherSection, string> = {
    students: 'My Students',
    'free-trials': 'Assigned Free Trials',
    schedule: 'Schedule',
    classes: 'My Classes',
    attendance: 'Attendance',
    evaluations: 'Student Evaluations',
    reports: 'Teacher Reports',
    messages: 'Messages',
    profile: 'Teacher Profile',
    settings: 'Teacher Settings',
  };

  const subtitleBySection: Record<TeacherSection, string> = {
    students: 'Assigned learners only, with academic actions and academy-routed communication.',
    'free-trials': 'Assigned trial sessions and teacher feedback workflow.',
    schedule: 'Upcoming timetable, live class access, and timezone-aware class timing.',
    classes: 'Class records, attendance status, reports, homework, and teaching notes.',
    attendance: 'Submit attendance for a selected class and date.',
    evaluations: 'Submit academic evaluations for assigned students.',
    reports: 'Teacher workload, completion, and student support summary.',
    messages: 'Academy, parent, student, and class-related message threads.',
    profile: 'Academic profile, availability, workload, and teacher documents.',
    settings: 'Notification, reminder, language, timezone, and availability preferences.',
  };

  const commonHeader = (
    <DashboardPageHeader
      eyebrow="TEACHER PORTAL"
      title={titleBySection[section]}
      subtitle={subtitleBySection[section]}
      action={section === 'schedule' ? undefined : (
        <ActionButton variant="secondary" onClick={() => navigate('/dashboard/teacher/schedule')}>
          <Icon name="calendar" size={18} />
          <DashboardText>Open Schedule</DashboardText>
        </ActionButton>
      )}
    />
  );

  const filteredStudents = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query ? students.filter((student) => Object.values(student).some((value) => String(value).toLowerCase().includes(query))) : students;
  }, [search]);

  const studentColumns: Array<DataTableColumn<StudentRow>> = [
    { header: 'Student', accessor: 'student' },
    { header: 'Program', accessor: 'program' },
    { header: 'Level', accessor: 'level' },
    { header: 'Next Class', accessor: 'nextClass' },
    { header: 'Progress', accessor: 'progress' },
    { header: 'Status', accessor: (row) => <StatusBadge label={row.status} /> },
    {
      header: 'Action',
      accessor: (row) => (
        <DashboardActionMenu
          primaryAction={{ label: 'Open Record', onClick: () => navigate(`/dashboard/teacher/students/${row.id}`) }}
          actions={[
            { label: 'View Attendance', onClick: () => navigate('/dashboard/teacher/attendance') },
            {
              label: 'Add Evaluation',
              onClick: () => {
                const eligibleEvaluation = evaluationRows.find((evaluation) => evaluation.studentId === row.id);
                if (!eligibleEvaluation) {
                  setToast({ type: 'info', message: 'No completed unevaluated class is available for this student.' });
                  return;
                }
                setEvaluationModal(eligibleEvaluation);
              },
            },
            {
              label: 'Add Class Note',
              onClick: () => {
                const relatedClass = classRows.find((classItem) => classItem.student === row.student) || classRows[0];
                if (relatedClass) {
                  setReportModal(relatedClass);
                  return;
                }

                setToast({ type: 'info', message: 'No class record is available for this student yet.' });
              },
            },
            { label: 'Message via Academy', onClick: () => setComposeOpen(true) },
          ]}
        />
      ),
    },
  ];

  if (teacherContextError && !loadingOperations) {
    return (
      <div className="dashboard-page dashboard-page--management">
        <Toast toast={toast} onClose={() => setToast(null)} />
        {commonHeader}
        {['students', 'schedule'].includes(section) && <TeacherLinkingDebugPanel route={`/dashboard/teacher/${section}`} />}
        <SectionCard title="Teacher profile is not connected">
          <p className="dashboard-empty-copy">{teacherContextError}</p>
        </SectionCard>
      </div>
    );
  }

  if (section === 'students') {
    return (
      <div className="dashboard-page dashboard-page--management">
        <Toast toast={toast} onClose={() => setToast(null)} />
        {commonHeader}
        <TeacherLinkingDebugPanel route="/dashboard/teacher/students" />
        <FilterBar search={search} onSearchChange={setSearch}>
          <label><span><DashboardText>Status</DashboardText></span><select defaultValue="all"><option value="all"><DashboardText>All assigned</DashboardText></option><option value="needs"><DashboardText>Needs support</DashboardText></option><option value="active"><DashboardText>Active</DashboardText></option></select></label>
        </FilterBar>
        <SectionCard title="Assigned Students" subtitle="Parent contact is handled through academy-approved messaging.">
          {filteredStudents.length > 0 ? (
            <DataTable columns={studentColumns} rows={filteredStudents} getRowKey={(row) => row.id} />
          ) : (
            <p className="dashboard-empty-copy"><DashboardText>No assigned students yet. Students assigned by the academy team will appear here.</DashboardText></p>
          )}
        </SectionCard>
        {evaluationModal && <TeacherEvaluationModal evaluation={evaluationModal} onClose={() => setEvaluationModal(null)} onSubmit={(formData) => handleEvaluationSubmit(evaluationModal, formData)} />}
        {reportModal && <ClassReportModal classItem={reportModal} onClose={() => setReportModal(null)} onSubmit={(formData) => handleClassReportSubmit(reportModal, formData)} />}
        {classDetails && <ClassDetailsModal classItem={classDetails} onClose={() => setClassDetails(null)} />}
        {composeOpen && <ComposeModal students={students} classRows={classRows} sending={savingAction === 'teacher-message'} onClose={() => setComposeOpen(false)} onSubmit={handleTeacherMessageSubmit} />}
      </div>
    );
  }

  if (section === 'free-trials') {
    return (
      <div className="dashboard-page dashboard-page--management">
        <Toast toast={toast} onClose={() => setToast(null)} />
        {commonHeader}
        <div className="dashboard-grid dashboard-grid--two">
          <SectionCard title="Trial Queue" subtitle="Teachers submit feedback only. Lead conversion remains with admin.">
            <div className="teacher-trials-list">
              {teacherTrials.length > 0 ? teacherTrials.map((trial) => (
                <TeacherTrialCard
                  key={String(trial.id)}
                  trial={trial as never}
                  onDetails={() => setTrialDetails(trial)}
                  onFeedback={() => setTrialFeedback(trial)}
                  onNoShow={async () => {
                    await updateTrialStatus(String(trial.id), 'no_show', trial.lead_id ? String(trial.lead_id) : null);
                    setToast({ type: 'success', message: 'No-show note sent to admin.' });
                    setTeacherTrials(await fetchTeacherTrials() as Array<Record<string, unknown>>);
                  }}
                />
              )) : <p className="dashboard-empty-copy"><DashboardText>No free trials assigned yet.</DashboardText></p>}
            </div>
          </SectionCard>
          <SectionCard title="Trial Feedback Checklist">
            <div className="teacher-checklist">
              {['Reading level', 'Tajweed level', 'Arabic level', 'Student engagement', 'Recommended level', 'Teacher feedback', 'Recommendation', 'Trial result'].map((item) => (
                <span key={item}><Icon name="check" size={16} /><DashboardText>{item}</DashboardText></span>
              ))}
            </div>
          </SectionCard>
        </div>
        {trialDetails && (
          <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={t('Trial details')}>
            <div className="dashboard-modal__panel">
              <div className="dashboard-card__header"><div><h2>{String(('lead' in trialDetails && typeof trialDetails.lead === 'object' ? (trialDetails.lead as { full_name?: string }).full_name : (trialDetails as TrialRow).lead) || 'Trial student')}</h2><p><DashboardText>Trial details and academy contact policy.</DashboardText></p></div><button type="button" className="dashboard-icon-button" aria-label={t('Close trial details')} onClick={() => setTrialDetails(null)}><Icon name="x" /></button></div>
              <div className="student-info-grid">
                <span><DashboardText>Program interest</DashboardText><strong><ProgramName name={String((trialDetails as TrialRow).program || ((trialDetails.lead as { programName?: string } | undefined)?.programName) || '') || null} /></strong></span>
                <span><DashboardText>Trial time</DashboardText><strong>{String((trialDetails as TrialRow).dateTime || `${(trialDetails as Record<string, unknown>).trial_date || t('Date pending')} ${(trialDetails as Record<string, unknown>).trial_time || ''}`)}</strong></span>
                <span><DashboardText>Status</DashboardText><strong><StatusBadge label={String(trialDetails.status || 'scheduled')} /></strong></span>
                <span><DashboardText>Admin owner</DashboardText><strong>{String((trialDetails as TrialRow).adminOwner || 'Admissions Team')}</strong></span>
                <span><DashboardText>Meeting link</DashboardText><strong>{String((trialDetails as Record<string, unknown>).meeting_link || t('Available from schedule when assigned'))}</strong></span>
                <span><DashboardText>Parent contact policy</DashboardText><strong><DashboardText>Message via Academy</DashboardText></strong></span>
              </div>
            </div>
          </div>
        )}
        {trialFeedback && (
          <TrialFeedbackModal
            title={String((trialFeedback.lead as { full_name?: string } | undefined)?.full_name || trialFeedback.lead || 'Trial student')}
            onClose={() => setTrialFeedback(null)}
            onSave={async (payload) => {
              await submitTrialFeedback(String(trialFeedback.id), { ...payload, leadId: trialFeedback.lead_id ? String(trialFeedback.lead_id) : null });
              setTrialFeedback(null);
              setToast({ type: 'success', message: 'Trial feedback submitted.' });
              setTeacherTrials(await fetchTeacherTrials() as Array<Record<string, unknown>>);
            }}
          />
        )}
      </div>
    );
  }

  if (section === 'schedule') {
    // The service labels today's classes "Today …" (also used to filter them); only the display is translated.
    const when = (value: string) => (value.startsWith('Today') ? `${t('Today')}${value.slice(5)}` : t(value));
    const scheduleColumns: Array<DataTableColumn<ClassRow>> = [
      { header: 'Time', accessor: (row) => when(row.dateTime) },
      { header: 'Student', accessor: (row) => t(row.student) },
      { header: 'Program', accessor: (row) => t(row.program) },
      { header: 'Platform', accessor: (row) => t(row.platform) },
      { header: 'Status', accessor: (row) => <StatusBadge label={row.status} /> },
      {
        header: 'Action',
        accessor: (row) => (
          <DashboardActionMenu
            primaryAction={{ label: 'Join Class', onClick: () => handleJoinClass(row) }}
            actions={[
              { label: 'I am Ready', onClick: () => handleClassLifecycle(row, 'ready'), hidden: row.isRecurringSchedule || !['Scheduled', 'Rescheduled'].includes(row.status) },
              { label: 'Start Class', onClick: () => handleClassLifecycle(row, 'live'), hidden: row.isRecurringSchedule || !['Scheduled', 'Rescheduled'].includes(row.status) },
              { label: 'End Class', onClick: () => handleClassLifecycle(row, 'completed'), hidden: row.isRecurringSchedule || row.status !== 'Live' },
              { label: 'Mark Attendance', onClick: () => navigate('/dashboard/teacher/attendance'), hidden: row.isRecurringSchedule },
              { label: 'Add Class Report', onClick: () => setReportModal(row), hidden: row.isRecurringSchedule },
              { label: 'View Details', onClick: () => setClassDetails(row) },
            ]}
          />
        ),
      },
    ];

    return (
      <div className="dashboard-page dashboard-page--management">
        <Toast toast={toast} onClose={() => setToast(null)} />
        {commonHeader}
        <TeacherLinkingDebugPanel route="/dashboard/teacher/schedule" />
        <SectionCard title="Today's Classes" subtitle="Timezone: Africa/Cairo">
          {classRows.filter((row) => row.dateTime.startsWith('Today')).length > 0 ? (
            <DataTable columns={scheduleColumns} rows={classRows.filter((row) => row.dateTime.startsWith('Today'))} getRowKey={(row) => row.id} />
          ) : (
            <p className="dashboard-empty-copy"><DashboardText>No classes scheduled today.</DashboardText></p>
          )}
        </SectionCard>
        <SectionCard title="Upcoming Classes" subtitle="Timetable view for assigned live and upcoming classes.">
          <div className="teacher-week-grid">
            {classRows.filter((row) => ['Live', 'Upcoming', 'Scheduled'].includes(row.status)).map((row) => (
              <article key={row.id}>
                <span>{when(row.dateTime)}</span>
                <strong>{t(row.student)}</strong>
                <p>{t(row.program)} - {t(row.platform)}</p>
                <StatusBadge label={row.status} />
                <div className="teacher-action-row">
                  <DashboardActionMenu
                    primaryAction={{ label: 'Join Class', onClick: () => handleJoinClass(row) }}
                    actions={[
                      { label: 'I am Ready', onClick: () => handleClassLifecycle(row, 'ready'), hidden: row.isRecurringSchedule || !['Scheduled', 'Rescheduled'].includes(row.status) },
                      { label: 'Start Class', onClick: () => handleClassLifecycle(row, 'live'), hidden: row.isRecurringSchedule || !['Scheduled', 'Rescheduled'].includes(row.status) },
                      { label: 'End Class', onClick: () => handleClassLifecycle(row, 'completed'), hidden: row.isRecurringSchedule || row.status !== 'Live' },
                      { label: 'View Details', onClick: () => setClassDetails(row) },
                      { label: 'Mark Attendance', onClick: () => navigate('/dashboard/teacher/attendance'), hidden: row.isRecurringSchedule },
                      { label: 'Add Class Report', onClick: () => setReportModal(row), hidden: row.isRecurringSchedule },
                    ]}
                  />
                </div>
              </article>
            ))}
            {classRows.filter((row) => ['Live', 'Upcoming', 'Scheduled'].includes(row.status)).length === 0 && <p className="dashboard-empty-copy"><DashboardText>No classes scheduled yet.</DashboardText></p>}
          </div>
        </SectionCard>
        {reportModal && <ClassReportModal classItem={reportModal} onClose={() => setReportModal(null)} onSubmit={(formData) => handleClassReportSubmit(reportModal, formData)} />}
        {classDetails && <ClassDetailsModal classItem={classDetails} onClose={() => setClassDetails(null)} />}
      </div>
    );
  }

  if (section === 'classes') {
    const rowsByTab = classRows.filter((row) => {
      if (activeClassTab === 'Today') return row.dateTime.startsWith('Today');
      if (activeClassTab === 'Upcoming') return ['Live', 'Upcoming', 'Scheduled'].includes(row.status);
      if (activeClassTab === 'Completed') return row.status === 'Completed';
      if (activeClassTab === 'Needs Report') return row.reportStatus === 'Needs Report';
      return ['Cancelled', 'Rescheduled'].includes(row.status);
    });
    const columns: Array<DataTableColumn<ClassRow>> = [
      { header: 'Student(s)', accessor: 'student' },
      { header: 'Program', accessor: 'program' },
      { header: 'Date/time', accessor: 'dateTime' },
      { header: 'Status', accessor: (row) => <StatusBadge label={row.status} /> },
      { header: 'Attendance', accessor: 'attendanceStatus' },
      { header: 'Report', accessor: 'reportStatus' },
      {
        header: 'Action',
        accessor: (row) => (
          <DashboardActionMenu
            primaryAction={{
              label: ['Live', 'Upcoming'].includes(row.status) ? 'Join Class' : row.reportStatus === 'Needs Report' ? 'Add Report' : 'View Details',
              onClick: row.isRecurringSchedule || ['Live', 'Upcoming', 'Scheduled', 'Rescheduled'].includes(row.status) ? () => handleJoinClass(row) : row.reportStatus === 'Needs Report' ? () => setReportModal(row) : () => setClassDetails(row),
            }}
            actions={[
              { label: 'I am Ready', onClick: () => handleClassLifecycle(row, 'ready'), hidden: row.isRecurringSchedule || !['Scheduled', 'Rescheduled'].includes(row.status) },
              { label: 'Start Class', onClick: () => handleClassLifecycle(row, 'live'), hidden: row.isRecurringSchedule || !['Scheduled', 'Rescheduled'].includes(row.status) },
              { label: 'End Class', onClick: () => handleClassLifecycle(row, 'completed'), hidden: row.isRecurringSchedule || row.status !== 'Live' },
              { label: row.reportStatus === 'Submitted' ? 'View Report' : 'Add Report', onClick: row.reportStatus === 'Submitted' ? () => setClassDetails(row) : () => setReportModal(row), hidden: row.isRecurringSchedule || row.reportStatus === 'Needs Report' },
              { label: 'Set Homework', onClick: () => setReportModal(row), hidden: row.isRecurringSchedule },
              { label: 'Mark Attendance', onClick: () => navigate('/dashboard/teacher/attendance'), hidden: row.isRecurringSchedule },
              { label: 'View Class Details', onClick: () => setClassDetails(row) },
            ]}
          />
        ),
      },
    ];

    return (
      <div className="dashboard-page dashboard-page--management">
        <Toast toast={toast} onClose={() => setToast(null)} />
        {commonHeader}
        <div className="student-message-tabs" role="tablist" aria-label={t('Class record filters')}>
          {['Today', 'Upcoming', 'Completed', 'Needs Report', 'Cancelled / Rescheduled'].map((tab) => <button key={tab} type="button" className={activeClassTab === tab ? 'is-active' : ''} onClick={() => setActiveClassTab(tab)}><DashboardText>{tab}</DashboardText></button>)}
        </div>
        <SectionCard title="Class Records" subtitle="Schedule shows when classes happen. My Classes records what happened in class.">
          {rowsByTab.length > 0 ? (
            <DataTable columns={columns} rows={rowsByTab} getRowKey={(row) => row.id} />
          ) : (
            <p className="dashboard-empty-copy"><DashboardText>No class records found for this filter.</DashboardText></p>
          )}
        </SectionCard>
        {reportModal && <ClassReportModal classItem={reportModal} onClose={() => setReportModal(null)} onSubmit={(formData) => handleClassReportSubmit(reportModal, formData)} />}
        {classDetails && <ClassDetailsModal classItem={classDetails} onClose={() => setClassDetails(null)} />}
      </div>
    );
  }

  if (section === 'attendance') {
    const attendanceClassRows = classRows.filter((classItem) => !classItem.isRecurringSchedule);
    const selectedClass = attendanceClassRows.find((classItem) => classItem.id === selectedClassId) || attendanceClassRows[0];
    return (
      <div className="dashboard-page dashboard-page--management">
        <Toast toast={toast} onClose={() => setToast(null)} />
        {commonHeader}
        <SectionCard title="Class Attendance" subtitle="Based on submitted attendance records.">
          {selectedClass ? (
            <form className="dashboard-form">
              <div className="teacher-form-grid">
                <label><span><DashboardText>Class</DashboardText></span><select value={selectedClassId} onChange={(event) => setSelectedClassId(event.target.value)}>{attendanceClassRows.map((classItem) => <option key={classItem.id} value={classItem.id}>{classItem.student} - {classItem.dateTime}</option>)}</select></label>
                <label><span><DashboardText>Date</DashboardText></span><input type="text" value={selectedClass.dateTime} readOnly /></label>
              </div>
              <div className="dashboard-attendance-list">
                {[selectedClass.student].map((student) => (
                  <div className="dashboard-attendance-row dashboard-attendance-row--expanded" key={student}>
                    <span>{student}</span>
                    {(['present', 'absent', 'late', 'excused'] as const).map((status) => (
                      <label key={status}>
                        <input
                          type="radio"
                          name={`attendance-${selectedClass.id}`}
                          value={status}
                          checked={attendanceStatus === status}
                          onChange={() => setAttendanceStatus(status)}
                        /> {status}
                      </label>
                    ))}
                    <input value={attendanceNotes} onChange={(event) => setAttendanceNotes(event.target.value)} placeholder={t('Attendance note')} />
                    <StatusBadge label={selectedClass.attendanceStatus === 'Submitted' ? 'submitted' : 'pending'} />
                  </div>
                ))}
              </div>
              <div className="dashboard-form-actions">
                <ActionButton
                  variant="copper"
                  disabled={savingAction === `attendance:${selectedClass.id}`}
                  onClick={async () => {
                    if (!selectedClass.studentId) {
                      setToast({ type: 'error', message: 'This class is missing a student record.' });
                      return;
                    }

                    setSavingAction(`attendance:${selectedClass.id}`);
                    try {
                      await markTeacherAttendance({
                        classId: selectedClass.id,
                        studentId: selectedClass.studentId,
                        status: attendanceStatus,
                        notes: attendanceNotes,
                      });
                      setToast({ type: 'success', message: 'Attendance submitted.' });
                      await loadTeacherOperations();
                    } catch (error) {
                      setToast({ type: 'error', message: error instanceof Error ? error.message : 'Unable to save attendance.' });
                    } finally {
                      setSavingAction(null);
                    }
                  }}
                >
                  {savingAction === `attendance:${selectedClass.id}` ? 'Saving...' : 'Save Attendance'}
                </ActionButton>
              </div>
            </form>
          ) : (
            <p className="dashboard-empty-copy"><DashboardText>No assigned classes need attendance.</DashboardText></p>
          )}
        </SectionCard>
        <SectionCard title="Completion Health">
          <div className="dashboard-insight-list">
            <EvaluationCard title="Submitted attendance" score={classRows.filter((classItem) => classItem.attendanceStatus === 'Submitted').length} note="Based on attendance records linked to assigned classes." />
            <EvaluationCard title="Pending attendance" score={classRows.filter((classItem) => classItem.attendanceStatus === 'Pending').length} note="Completed classes awaiting attendance submission." />
          </div>
        </SectionCard>
      </div>
    );
  }

  if (section === 'evaluations') {
    const columns: Array<DataTableColumn<EvaluationRow>> = [
      { header: 'Student', accessor: 'student' },
      { header: 'Program', accessor: 'program' },
      { header: 'Related Class', accessor: 'relatedClass' },
      { header: 'Status', accessor: (row) => <StatusBadge label={row.status} /> },
      { header: 'Action', accessor: (row) => <ActionButton variant="ghost" onClick={() => setEvaluationModal(row)}><DashboardText>Evaluate</DashboardText></ActionButton> },
    ];

    return (
      <div className="dashboard-page dashboard-page--management">
        <Toast toast={toast} onClose={() => setToast(null)} />
        {commonHeader}
        <FilterBar search={search} onSearchChange={setSearch}>
          <label><span><DashboardText>Status</DashboardText></span><select defaultValue="Pending evaluations"><option value="Pending evaluations"><DashboardText>Pending evaluations</DashboardText></option><option value="Drafts"><DashboardText>Drafts</DashboardText></option><option value="Submitted"><DashboardText>Submitted</DashboardText></option><option value="Needs review"><DashboardText>Needs review</DashboardText></option></select></label>
        </FilterBar>
        <SectionCard title="Evaluation Queue">
          <DataTable columns={columns} rows={evaluationRows} getRowKey={(row) => row.id} />
        </SectionCard>
        {evaluationModal && <TeacherEvaluationModal evaluation={evaluationModal} onClose={() => setEvaluationModal(null)} onSubmit={(formData) => handleEvaluationSubmit(evaluationModal, formData)} />}
      </div>
    );
  }

  if (section === 'reports') {
    return (
      <div className="dashboard-page dashboard-page--management">
        {commonHeader}
        <div className="dashboard-stats-grid dashboard-stats-grid--teacher">
          {[
            { label: 'Classes This Week', value: classRows.length, trend: 'Assigned class records', icon: 'calendar' },
            { label: 'Attendance Submitted', value: classRows.filter((classItem) => classItem.attendanceStatus === 'Submitted').length, trend: 'Linked attendance records', icon: 'clipboard' },
            { label: 'Pending Evaluations', value: evaluationRows.length, trend: 'Completed classes awaiting evaluation', icon: 'chart' },
            { label: 'Trial Feedback', value: `${teacherTrials.length}`, trend: 'Assigned trial records', icon: 'gift' },
          ].map((stat) => <StatCard key={stat.label} {...stat} />)}
        </div>
        <div className="dashboard-grid dashboard-grid--two">
          <SectionCard title="Teacher Performance">
            <div className="dashboard-insight-list">
              <EvaluationCard title="Assigned students" score={students.length} note="Students where assigned_teacher_id matches this teacher profile." />
              <EvaluationCard title="Completed classes" score={classRows.filter((classItem) => classItem.status === 'Completed').length} note="Completed class records from Supabase." />
              <EvaluationCard title="Reports submitted" score={classRows.filter((classItem) => classItem.reportStatus === 'Submitted').length} note="Classes with lesson or homework notes saved." />
            </div>
          </SectionCard>
          <SectionCard title="Report Actions">
            <div className="teacher-checklist">
              <button type="button" onClick={() => window.print()}><Icon name="download" size={16} /><DashboardText>Export My Report</DashboardText></button>
              <button type="button" onClick={() => navigate('/dashboard/teacher/evaluations')}><Icon name="clipboard" size={16} /><DashboardText>View Pending Evaluations</DashboardText></button>
              <button type="button" onClick={() => navigate('/dashboard/teacher/students')}><Icon name="users" size={16} /><DashboardText>View Students Needing Support</DashboardText></button>
              <button type="button" onClick={() => navigate('/dashboard/teacher/classes')}><Icon name="fileText" size={16} /><DashboardText>View Pending Class Reports</DashboardText></button>
            </div>
          </SectionCard>
        </div>
      </div>
    );
  }

  if (section === 'messages') {
    const selectedThread = messageRows.find((message) => message.id === selectedMessageId) || messageRows[0] || null;
    const filteredMessages = messageRows.filter((message) => {
      const query = search.trim().toLowerCase();
      if (!query) return true;
      return [message.from, message.to, message.subject, message.body, message.student, message.relatedClass, message.category]
        .some((value) => value.toLowerCase().includes(query));
    });
    return (
      <div className="dashboard-page dashboard-page--management">
        <Toast toast={toast} onClose={() => setToast(null)} />
        <DashboardPageHeader eyebrow="TEACHER PORTAL" title="Messages" subtitle={subtitleBySection.messages} action={<ActionButton variant="copper" onClick={() => setComposeOpen(true)}><Icon name="send" size={16} /><DashboardText>New Message</DashboardText></ActionButton>} />
        <FilterBar search={search} onSearchChange={setSearch}>
          <label><span><DashboardText>Filter by student</DashboardText></span><select defaultValue="All students"><option value="All students"><DashboardText>All students</DashboardText></option>{students.map((student) => <option key={student.id}>{student.student}</option>)}</select></label>
        </FilterBar>
        <div className="dashboard-grid dashboard-grid--two student-messages-layout">
          <SectionCard title="Inbox">
            <div className="student-messages-list">
              {messagesLoading && <p className="dashboard-empty-copy"><DashboardText>Loading messages...</DashboardText></p>}
              {messagesError && <p className="dashboard-inline-error">{messagesError}</p>}
              {!messagesLoading && filteredMessages.length === 0 && <p className="dashboard-empty-copy"><DashboardText>No messages yet.</DashboardText></p>}
              {filteredMessages.map((thread) => (
                <button className={`student-message-card ${selectedThread && thread.id === selectedThread.id ? 'is-selected' : ''}`} type="button" key={thread.id} onClick={() => selectTeacherMessage(thread)}>
                  <div><strong>{thread.direction === 'incoming' ? thread.from : `To ${thread.to}`}</strong>{thread.unread && <StatusBadge label="new" />}</div>
                  <h3>{thread.subject}</h3>
                  <p>{thread.preview}</p>
                  <footer><span>{thread.student}</span><small>{thread.relatedClass}</small></footer>
                </button>
              ))}
            </div>
          </SectionCard>
          <SectionCard title="Message Thread">
            {selectedThread ? (
              <div className="student-message-detail">
                <div className="student-message-detail__header">
                  <div><span>{selectedThread.from}</span><h2>{selectedThread.subject}</h2><p>{selectedThread.student} - {selectedThread.relatedClass}</p></div>
                  <DashboardActionMenu
                    primaryAction={{ label: 'Reply', onClick: () => setComposeOpen(true) }}
                    actions={[
                      { label: 'Message Admin', onClick: () => setComposeOpen(true) },
                      { label: 'Send Parent Note for Admin Review', onClick: () => setComposeOpen(true) },
                    ]}
                  />
                </div>
                <p>{selectedThread.body}</p>
              </div>
            ) : (
              <p className="dashboard-empty-copy"><DashboardText>Select a message when one is available.</DashboardText></p>
            )}
          </SectionCard>
        </div>
        {composeOpen && <ComposeModal students={students} classRows={classRows} selectedMessage={selectedThread} sending={savingAction === 'teacher-message'} onClose={() => setComposeOpen(false)} onSubmit={handleTeacherMessageSubmit} />}
      </div>
    );
  }

  if (section === 'profile') {
    return (
      <div className="dashboard-page dashboard-page--management">
        <Toast toast={toast} onClose={() => setToast(null)} />
        {commonHeader}
        {profileError && <p className="dashboard-inline-error">{profileError}</p>}
        <div className="dashboard-grid dashboard-grid--two student-profile-layout">
          <ProfilePanel name={teacherProfile?.name || 'Teacher Profile'} subtitle={teacherProfile?.email || 'Teacher profile'} role="teacher" status={teacherProfile?.status || 'Loading'} items={[{ label: 'Languages', value: teacherProfile?.languages.join(', ') || 'Not set' }, { label: 'Availability', value: teacherProfile?.availability || 'Not set' }, { label: 'Assigned students', value: String(teacherProfile?.assignedStudents ?? students.length) }, { label: 'Classes', value: String(teacherProfile?.classesCount ?? classRows.length) }, { label: 'Specialization', value: teacherProfile?.specialization || 'Not set' }, { label: 'Phone', value: teacherProfile?.phone || 'Not set' }]} />
          <SectionCard title="Academic Profile">
            <form className="dashboard-form" onSubmit={(event) => { event.preventDefault(); handleProfileSave(new FormData(event.currentTarget)); }}>
              <label><span><DashboardText>Specialization</DashboardText></span><input name="specialization" defaultValue={teacherProfile?.specialization || ''} /></label>
              <label><span><DashboardText>Languages</DashboardText></span><input name="languages" defaultValue={teacherProfile?.languages.join(', ') || ''} placeholder={t('Arabic, English')} /></label>
              <label><span><DashboardText>Bio</DashboardText></span><textarea name="bio" rows={4} defaultValue={teacherProfile?.bio || ''} /></label>
              <label><span><DashboardText>Profile photo</DashboardText></span><input type="file" disabled title={t('Profile photo storage is not configured for teacher images yet.')} /></label>
              <div className="teacher-checklist">
                <span><Icon name="certificate" size={16} /><DashboardText>Ijazah document on file</DashboardText></span>
                <span><Icon name="document" size={16} /><DashboardText>Identity document verified</DashboardText></span>
                <span><Icon name="shieldCheck" size={16} /><DashboardText>Hourly rate, role, status, assigned students, and permissions are admin-managed</DashboardText></span>
              </div>
              <div className="dashboard-form-actions"><ActionButton type="submit" variant="copper" disabled={savingAction === 'teacher-profile'}>{savingAction === 'teacher-profile' ? 'Saving' : 'Save Profile'}</ActionButton><ActionButton variant="secondary" onClick={() => navigate('/dashboard/teacher/settings')}><DashboardText>Notification Preferences</DashboardText></ActionButton></div>
            </form>
          </SectionCard>
        </div>
      </div>
    );
  }

  return (
    <div className="dashboard-page dashboard-page--management">
      <Toast toast={toast} onClose={() => setToast(null)} />
      {commonHeader}
      {profileError && <p className="dashboard-inline-error">{profileError}</p>}
      <div className="dashboard-grid dashboard-grid--two student-settings-layout">
        <SectionCard title="Notification Preferences">
          <form className="dashboard-form" onSubmit={(event) => { event.preventDefault(); handleSettingsSave(new FormData(event.currentTarget)); }}>
            {[
              ['classReminders', 'Class reminders'],
              ['trialReminders', 'Free trial reminders'],
              ['evaluationReminders', 'Evaluation reminders'],
              ['whatsapp', 'WhatsApp notifications'],
              ['email', 'Email notifications'],
            ].map(([key, label]) => <label className="student-setting-toggle" key={key}><span><strong><DashboardText>{label}</DashboardText></strong><small><DashboardText>Stored on your profile preferences.</DashboardText></small></span><input type="checkbox" checked={Boolean(teacherPrefs[key])} onChange={(event) => setTeacherPrefs((current) => ({ ...current, [key]: event.target.checked }))} /></label>)}
            <label><span><DashboardText>Language</DashboardText></span><select name="language" defaultValue={teacherProfile?.language || 'English'}><option value="English"><DashboardText>English</DashboardText></option><option value="Arabic"><DashboardText>Arabic</DashboardText></option><option value="Urdu"><DashboardText>Urdu</DashboardText></option></select></label>
            <label><span><DashboardText>Timezone</DashboardText></span><select name="timezone" defaultValue={teacherProfile?.timezone || 'Africa/Cairo'}><option value="Africa/Cairo"><DashboardText>Africa/Cairo</DashboardText></option><option value="Europe/London"><DashboardText>Europe/London</DashboardText></option><option value="America/New_York"><DashboardText>America/New_York</DashboardText></option><option value="Asia/Riyadh"><DashboardText>Asia/Riyadh</DashboardText></option></select></label>
            <div className="dashboard-form-actions"><ActionButton type="submit" variant="copper" disabled={savingAction === 'teacher-settings'}>{savingAction === 'teacher-settings' ? 'Saving' : 'Save Preferences'}</ActionButton></div>
          </form>
        </SectionCard>
        <SectionCard title="Security and Availability">
          <div className="student-security-list">
            <button type="button" onClick={handlePasswordReset} disabled={savingAction === 'teacher-password'}><Icon name="lock" size={16} /><DashboardText>Send Password Reset</DashboardText><Icon name="chevronRight" size={16} /></button>
          </div>
          <form className="dashboard-form" onSubmit={(event) => { event.preventDefault(); handleAvailabilityRequest(new FormData(event.currentTarget)); }}>
            <label><span><DashboardText>Availability preferences</DashboardText></span><textarea name="availabilityRequest" rows={4} defaultValue={teacherProfile?.availability || ''} required /></label>
            <div className="dashboard-form-actions"><ActionButton type="submit" variant="secondary" disabled={savingAction === 'teacher-availability'}>{savingAction === 'teacher-availability' ? 'Sending' : 'Request Availability Update'}</ActionButton></div>
          </form>
        </SectionCard>
      </div>
    </div>
  );
}
