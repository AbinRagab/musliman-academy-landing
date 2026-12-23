import { useEffect, useMemo, useState } from 'react';
import Icon from '../../components/Icon';
import ActionButton from '../components/ActionButton';
import DashboardSkeleton from '../components/DashboardSkeleton';
import SectionCard from '../components/SectionCard';
import ClassDetailsModal from '../components/student/ClassDetailsModal';
import HomeworkDetailsModal from '../components/student/HomeworkDetailsModal';
import {
  ClassListCard,
  ComposeMessageModal,
  EmptyState,
  NextClassCard,
  StudentModal,
  StudentPageHeader,
  StudentStatCard,
} from '../components/student/StudentPortalComponents';
import { fetchStudentClassesData, submitRescheduleRequest } from '../services/studentClassesService';
import { sendStudentMessage } from '../services/studentMessagesService';
import {
  getHomeworkForClass,
  getNextClass,
  type StudentClassSession,
  type StudentPortalProfile,
} from '../services/studentService';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { DashboardText } from '../i18n/DashboardLanguageProvider';
import { formatDate } from '../i18n/format';

type ScheduleData = {
  profile: StudentPortalProfile;
  classes: StudentClassSession[];
  upcomingClasses: StudentClassSession[];
};

const dayOrder = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function weekdayFromDate(dateLabel: string) {
  const parsed = new Date(dateLabel);
  return Number.isNaN(parsed.getTime()) ? 'Scheduled' : formatDate(parsed, { weekday: 'long' });
}

export default function StudentSchedule() {
  const { t, language } = useDashboardLanguage();
  const [data, setData] = useState<ScheduleData | null>(null);
  const [rescheduleClass, setRescheduleClass] = useState<StudentClassSession | null>(null);
  const [selectedClassForDetails, setSelectedClassForDetails] = useState<StudentClassSession | null>(null);
  const [selectedClassForHomework, setSelectedClassForHomework] = useState<StudentClassSession | null>(null);
  const [selectedClassWithoutMeetingLink, setSelectedClassWithoutMeetingLink] = useState<StudentClassSession | null>(null);
  const [isClassDetailsOpen, setIsClassDetailsOpen] = useState(false);
  const [isHomeworkModalOpen, setIsHomeworkModalOpen] = useState(false);
  const [compose, setCompose] = useState<{ to: string; subject: string } | null>(null);

  // Reload when the language changes: the service formats dates and times in the current language.
  useEffect(() => {
    fetchStudentClassesData().then(setData);
  }, [language]);

  const weekly = useMemo(() => {
    const upcoming = data?.upcomingClasses || [];
    return dayOrder.map((day) => ({
      day,
      sessions: upcoming.filter((session) => weekdayFromDate(session.date) === day),
    }));
  }, [data]);

  if (!data) {
    return (
      <div className="dashboard-page dashboard-page--management">
        <StudentPageHeader title="Schedule" subtitle="Loading your upcoming timetable." />
        <DashboardSkeleton cards={4} rows={6} label="Loading student schedule data" />
      </div>
    );
  }

  const nextClass = getNextClass(data.upcomingClasses);

  return (
    <div className="dashboard-page dashboard-page--management">
      {compose && (
        <ComposeMessageModal
          to={compose.to}
          subject={compose.subject}
          onClose={() => setCompose(null)}
          onSend={(payload) => sendStudentMessage(payload).then(() => setCompose(null))}
        />
      )}
      {rescheduleClass && (
        <StudentModal
          title="Request Reschedule"
          description="Send your preferred time to the academy scheduling team."
          onClose={() => setRescheduleClass(null)}
          footer={(
            <ActionButton type="submit" form="student-reschedule-form">
              <Icon name="send" size={16} />
              <DashboardText>Submit Request</DashboardText>
            </ActionButton>
          )}
        >
          <form
            id="student-reschedule-form"
            className="dashboard-form"
            onSubmit={(event) => {
              event.preventDefault();
              const formData = new FormData(event.currentTarget);
              submitRescheduleRequest({
                classId: rescheduleClass.id,
                preferredDateTime: String(formData.get('preferredDateTime') || ''),
                reason: String(formData.get('reason') || ''),
              }).then(() => setRescheduleClass(null));
            }}
          >
            <label>
              <span><DashboardText>Selected class</DashboardText></span>
              <input readOnly value={`${rescheduleClass.title} - ${rescheduleClass.date} ${rescheduleClass.time}`} />
            </label>
            <label>
              <span><DashboardText>Preferred new date/time</DashboardText></span>
              <input name="preferredDateTime" type="datetime-local" required />
            </label>
            <label>
              <span><DashboardText>Reason</DashboardText></span>
              <textarea name="reason" rows={4} required />
            </label>
          </form>
        </StudentModal>
      )}
      {isClassDetailsOpen && selectedClassForDetails && (
        <ClassDetailsModal
          classSession={selectedClassForDetails}
          onClose={() => {
            setIsClassDetailsOpen(false);
            setSelectedClassForDetails(null);
          }}
        />
      )}
      {isHomeworkModalOpen && selectedClassForHomework && (
        <HomeworkDetailsModal
          classSession={selectedClassForHomework}
          homework={getHomeworkForClass(selectedClassForHomework)}
          onClose={() => {
            setIsHomeworkModalOpen(false);
            setSelectedClassForHomework(null);
          }}
        />
      )}
      {selectedClassWithoutMeetingLink && (
        <StudentModal
          title="Meeting Link Unavailable"
          onClose={() => setSelectedClassWithoutMeetingLink(null)}
          footer={(
            <div className="student-card-actions">
              <ActionButton variant="secondary" onClick={() => setSelectedClassWithoutMeetingLink(null)}><DashboardText>Close</DashboardText></ActionButton>
              <ActionButton
                onClick={() => {
                  setCompose({ to: 'Academy Team', subject: `Meeting link request: ${selectedClassWithoutMeetingLink.title}` });
                  setSelectedClassWithoutMeetingLink(null);
                }}
              >
                <Icon name="support" size={16} />
                <DashboardText>Contact Academy Team</DashboardText>
              </ActionButton>
            </div>
          )}
        >
          <p className="student-modal-copy"><DashboardText>Meeting link is not available. Please contact the academy team.</DashboardText></p>
        </StudentModal>
      )}

      <StudentPageHeader
        title="Schedule"
        subtitle="Upcoming timetable and next sessions only."
        action={(
          <ActionButton variant="secondary" onClick={() => nextClass ? setRescheduleClass(nextClass) : setCompose({ to: 'Academy Team', subject: 'Schedule request' })}>
            <Icon name="calendar" size={17} />
            <DashboardText>Request Reschedule</DashboardText>
          </ActionButton>
        )}
      />

      <NextClassCard classSession={nextClass} onContact={() => setCompose({ to: 'Academy Team', subject: 'Class link request' })} />

      <div className="dashboard-stats-grid">
        <StudentStatCard label="Upcoming Sessions" value={data.upcomingClasses.length} trend="Confirmed schedule" icon="calendar" />
        <StudentStatCard label="Teacher" value={data.profile.teacher.replace('Ust. ', '').replace('Sh. ', '')} trend={t(data.profile.program)} icon="teacher" />
        <StudentStatCard label="Timezone" value={data.profile.timezone} trend="Student preference" icon="globe" />
        <StudentStatCard label="Program" value={t(data.profile.program)} trend={t(data.profile.level)} icon="quran" />
      </div>

      <SectionCard title="Weekly Timetable" subtitle="Confirmed upcoming classes by day">
        <div className="student-week-grid">
          {weekly.map((day) => (
            <article key={day.day}>
              <h3>{t(day.day)}</h3>
              {day.sessions.length ? day.sessions.map((session) => (
                <div key={session.id}>
                  <strong>{session.time}</strong>
                  <span>{session.title}</span>
                  <small>{session.teacher}</small>
                </div>
              )) : <p><DashboardText>No class scheduled</DashboardText></p>}
            </article>
          ))}
        </div>
      </SectionCard>

      <SectionCard title="Upcoming Sessions" subtitle="Join links and session details">
        <div className="student-card-list">
          {data.upcomingClasses.length ? data.upcomingClasses.map((session) => (
            <ClassListCard
              key={session.id}
              session={session}
              variant="schedule"
              onViewDetails={(selectedSession) => {
                setSelectedClassForDetails(selectedSession);
                setIsClassDetailsOpen(true);
              }}
              onMeetingLinkUnavailable={setSelectedClassWithoutMeetingLink}
              onViewHomework={(selectedSession) => {
                setSelectedClassForHomework(selectedSession);
                setIsHomeworkModalOpen(true);
              }}
            />
          )) : <EmptyState title="No upcoming sessions" description="Your next class will appear here after scheduling confirmation." />}
        </div>
      </SectionCard>
    </div>
  );
}
