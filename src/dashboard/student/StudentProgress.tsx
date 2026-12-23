import { useEffect, useState } from 'react';
import Icon from '../../components/Icon';
import DashboardSkeleton from '../components/DashboardSkeleton';
import ProgressBar from '../components/ProgressBar';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import { ProgressSkillCard, StudentPageHeader, StudentStatCard } from '../components/student/StudentPortalComponents';
import { fetchStudentProgressData } from '../services/studentProgressService';
import { type StudentPortalProfile, type StudentProgressTopic, type StudentSkillRating } from '../services/studentService';
import { DashboardText, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';

type ProgressData = {
  profile: StudentPortalProfile;
  skills: StudentSkillRating[];
  topics: StudentProgressTopic[];
  attendanceContribution: number;
  homeworkContribution: number;
  recommendations: {
    focusArea: string;
    revisionAdvice: string;
    homeworkAdvice: string;
  };
};

export default function StudentProgress() {
  const { t, language } = useDashboardLanguage();
  const [data, setData] = useState<ProgressData | null>(null);

  // Reload when the language changes: the service formats dates and times in the current language.
  useEffect(() => {
    fetchStudentProgressData().then(setData);
  }, [language]);

  if (!data) {
    return (
      <div className="dashboard-page dashboard-page--management">
        <StudentPageHeader title="Progress" subtitle="Loading learning progress, skill ratings, and recommendations." />
        <DashboardSkeleton cards={4} rows={5} label="Loading student progress data" />
      </div>
    );
  }

  return (
    <div className="dashboard-page dashboard-page--management">
      <StudentPageHeader
        title="Progress"
        subtitle="Learning progress, levels, skills, recent lesson topics, and teacher recommendations."
        action={<StatusBadge label="Calculated by System" />}
      />

      <div className="dashboard-stats-grid">
        <StudentStatCard label="Current Course" value={t(data.profile.program)} trend={t(data.profile.level)} icon="quran" />
        <StudentStatCard label="Overall Progress" value={`${data.profile.overallProgress}%`} trend="From evaluations and completed lessons" icon="chart" />
        <StudentStatCard label="Completed Lessons" value={data.profile.completedLessons} trend="Teacher-recorded lessons" icon="book" />
        <StudentStatCard label="Attendance Contribution" value={`${data.attendanceContribution}%`} trend="Present and late records" icon="clipboard" />
      </div>

      <div className="dashboard-grid dashboard-grid--two">
        <SectionCard title="Progress Summary" subtitle="Academic indicators for the current level">
          <div className="student-progress-stack">
            <ProgressBar value={data.profile.overallProgress} label="Overall progress" />
            <ProgressBar value={data.attendanceContribution} label="Attendance contribution" />
            <ProgressBar value={data.homeworkContribution} label="Homework contribution" />
          </div>
        </SectionCard>

        <SectionCard title="Teacher Recommendations" subtitle="Current focus for the next learning cycle">
          <div className="student-recommendation-list">
            <article>
              <Icon name="star" size={17} />
              <span><DashboardText>Next focus area</DashboardText></span>
              <p>{t(data.recommendations.focusArea)}</p>
            </article>
            <article>
              <Icon name="book" size={17} />
              <span><DashboardText>Revision advice</DashboardText></span>
              <p>{t(data.recommendations.revisionAdvice)}</p>
            </article>
            <article>
              <Icon name="document" size={17} />
              <span><DashboardText>Homework advice</DashboardText></span>
              <p>{t(data.recommendations.homeworkAdvice)}</p>
            </article>
          </div>
        </SectionCard>
      </div>

      <SectionCard title="Skill Ratings" subtitle="Teacher evaluation areas">
        <div className="student-skills-grid">
          {data.skills.map((skill) => <ProgressSkillCard key={skill.label} skill={skill} />)}
        </div>
        {data.skills.length === 0 && <p className="dashboard-empty-copy"><DashboardText>No evaluation yet.</DashboardText></p>}
      </SectionCard>

      <SectionCard title="Recent Lesson Topics" subtitle="Compact view without horizontal scrolling">
        <div className="student-topic-list">
          {data.topics.map((topic) => (
            <article key={topic.id}>
              <div>
                <h3>{topic.topic}</h3>
                <p>{topic.classDate} - {topic.teacher}</p>
              </div>
              <StatusBadge label={topic.score} />
              <p>{topic.feedback}</p>
            </article>
          ))}
        </div>
        {data.topics.length === 0 && <p className="dashboard-empty-copy"><DashboardText>No evaluation yet.</DashboardText></p>}
      </SectionCard>
    </div>
  );
}
