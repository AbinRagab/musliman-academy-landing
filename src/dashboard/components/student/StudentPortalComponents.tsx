import { useRef, type CSSProperties, type ReactNode } from 'react';
import Icon from '../../../components/Icon';
import { DismissConfirm } from '../DashboardModal';
import { useModalBehaviour } from '../useModalBehaviour';
import ActionButton from '../ActionButton';
import DashboardActionMenu from '../DashboardActionMenu';
import DashboardPageHeader from '../DashboardPageHeader';
import SectionCard from '../SectionCard';
import StatCard from '../StatCard';
import StatusBadge from '../StatusBadge';
import ProgressBar from '../ProgressBar';
import { DashboardText, useDashboardLanguage } from '../../i18n/DashboardLanguageProvider';
import {
  openExternalLink,
  type StudentAttendanceStatus,
  type StudentClassSession,
  type StudentHomeworkItem,
  type StudentMessage,
  type StudentPayment,
  type StudentSkillRating,
} from '../../services/studentService';

type ModalProps = {
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  wide?: boolean;
};

export function StudentPageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle: string;
  action?: ReactNode;
}) {
  return <DashboardPageHeader eyebrow="STUDENT PORTAL" title={title} subtitle={subtitle} action={action} />;
}

export function StudentStatCard({
  label,
  value,
  trend,
  icon,
}: {
  label: string;
  value: string | number;
  trend: string;
  icon: string;
}) {
  return <StatCard label={label} value={value} trend={trend} icon={icon} />;
}

export function StudentModal({ title, description, children, footer, onClose, wide = false }: ModalProps) {
  const { t } = useDashboardLanguage();
  const panelRef = useRef<HTMLElement>(null);
  const { requestDismiss, confirmingDismiss, keepEditing } = useModalBehaviour(panelRef, onClose);

  return (
    <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={t(title)}>
      <button className="dashboard-modal__backdrop" type="button" tabIndex={-1} aria-hidden="true" onClick={requestDismiss} />
      <section ref={panelRef} tabIndex={-1} className={`dashboard-modal__panel ${wide ? 'dashboard-modal__panel--wide' : ''}`}>
        <div className="dashboard-modal__header">
          <div>
            <h2>{t(title)}</h2>
            {description && <p>{t(description)}</p>}
          </div>
          <button type="button" className="dashboard-icon-button" aria-label={t('Close modal')} onClick={onClose}>
            <Icon name="x" size={17} />
          </button>
        </div>
        {confirmingDismiss && <DismissConfirm onKeep={keepEditing} onDiscard={onClose} />}
        <div className="dashboard-modal__body">{children}</div>
        {footer && <div className="dashboard-modal__footer">{footer}</div>}
      </section>
    </div>
  );
}

export function AttendanceBadge({ status }: { status: StudentAttendanceStatus | string }) {
  return <StatusBadge label={status} />;
}

export function EmptyState({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  const { t } = useDashboardLanguage();

  return (
    <div className="student-empty-state">
      <Icon name="sparkles" size={24} />
      <h3>{t(title)}</h3>
      <p>{t(description)}</p>
      {action}
    </div>
  );
}

export function FeatureUnavailableModal({ feature, onClose }: { feature: string; onClose: () => void }) {
  const { t } = useDashboardLanguage();

  return (
    <StudentModal
      title={t('{{feature}} Unavailable', { feature: t(feature) })}
      description="This feature is not enabled for the current portal configuration."
      onClose={onClose}
      footer={<ActionButton onClick={onClose}><DashboardText>Close</DashboardText></ActionButton>}
    >
      <p className="student-modal-copy">{t('Contact the academy team if this feature should be enabled for your account.')}</p>
    </StudentModal>
  );
}

export function NextClassCard({
  classSession,
  onContact,
  compact = false,
}: {
  classSession: StudentClassSession | null;
  onContact: () => void;
  compact?: boolean;
}) {
  const { t } = useDashboardLanguage();

  if (!classSession) {
    return (
      <SectionCard title="Next Class" subtitle="No upcoming class is scheduled yet.">
        <div className="student-next-class student-next-class--empty">
          <p>{t('Your timetable will appear here when the academy team confirms your next session.')}</p>
          <ActionButton variant="secondary" onClick={onContact}>
            <Icon name="support" size={16} />
            {t('Contact Academy Team')}
          </ActionButton>
        </div>
      </SectionCard>
    );
  }

  const canJoin = Boolean(classSession.meetingLink);

  return (
    <SectionCard
      className={compact ? 'student-next-class-card student-next-class-card--compact' : 'student-next-class-card'}
      title="Next Class"
      subtitle={t('{{date}} at {{time}} ({{timezone}})', { date: classSession.date, time: classSession.time, timezone: classSession.timezone })}
      action={<StatusBadge label={classSession.status} />}
    >
      <div className="student-next-class">
        <div>
          <h3>{t(classSession.title)}</h3>
          <p>{t(classSession.teacher)} - {t(classSession.platform)}</p>
          <span>{t(classSession.program)} / {t(classSession.level)}</span>
        </div>
        <ActionButton
          variant={canJoin ? 'primary' : 'secondary'}
          onClick={() => {
            if (!openExternalLink(classSession.meetingLink)) {
              onContact();
            }
          }}
        >
          <Icon name={canJoin ? 'video' : 'support'} size={16} />
          {canJoin ? t('Join Class') : t('Contact Academy Team')}
        </ActionButton>
      </div>
    </SectionCard>
  );
}

export function ClassListCard({
  session,
  variant,
  onViewDetails,
  onReportIssue,
  onViewHomework,
  onMeetingLinkUnavailable,
}: {
  session: StudentClassSession;
  variant: 'schedule' | 'history';
  onViewDetails: (session: StudentClassSession) => void;
  onReportIssue?: (session: StudentClassSession) => void;
  onViewHomework?: (session: StudentClassSession) => void;
  onMeetingLinkUnavailable?: (session: StudentClassSession) => void;
}) {
  const { t } = useDashboardLanguage();
  const canJoin = (session.status === 'scheduled' || session.status === 'live') && Boolean(session.meetingLink);
  const isUpcoming = session.status === 'scheduled' || session.status === 'live';
  const completed = session.status === 'completed';
  const joinSession = () => {
    if (!openExternalLink(session.meetingLink)) {
      onMeetingLinkUnavailable?.(session);
    }
  };

  return (
    <article className="student-class-list-card">
      <div className="student-class-list-card__main">
        <div className="student-class-date">
          <strong>{session.date.split(',')[0]}</strong>
          <span>{session.time}</span>
        </div>
        <div>
          <h3>{t(session.title)}</h3>
          <p>{session.teacher} - {t(session.platform)}</p>
          <div className="student-meta-row">
            <StatusBadge label={session.status} />
            {session.attendanceStatus && <AttendanceBadge status={session.attendanceStatus} />}
            <span>{session.timezone}</span>
          </div>
        </div>
      </div>
      {variant === 'history' && (
        <div className="student-class-summary-grid">
          <span>{t('Lesson covered')} <strong>{session.lessonCovered || t('Not recorded yet')}</strong></span>
          <span>{t('Homework')} <strong>{session.homeworkAssigned || t('No homework assigned')}</strong></span>
          <span>{t('Teacher notes')} <strong>{session.teacherNotes || t('No notes published')}</strong></span>
        </div>
      )}
      <div className="student-card-actions">
        <DashboardActionMenu
          primaryAction={{
            label: isUpcoming ? 'Join Class' : completed ? 'View Lesson Summary' : 'View Details',
            icon: <Icon name={isUpcoming ? 'video' : 'eye'} size={15} />,
            onClick: isUpcoming ? joinSession : () => onViewDetails(session),
            variant: canJoin || !isUpcoming ? 'primary' : 'secondary',
          }}
          actions={[
            { label: 'View Details', icon: <Icon name="eye" size={15} />, onClick: () => onViewDetails(session), hidden: !isUpcoming && !completed },
            { label: 'View Homework', icon: <Icon name="document" size={15} />, onClick: () => onViewHomework?.(session), hidden: !session.homeworkAssigned || !onViewHomework },
            { label: 'Request Reschedule', icon: <Icon name="calendar" size={15} />, onClick: () => onReportIssue?.(session), hidden: variant !== 'schedule' || !onReportIssue },
            { label: 'Report Issue', icon: <Icon name="question" size={15} />, onClick: () => onReportIssue?.(session), hidden: variant !== 'history' || !onReportIssue },
          ]}
        />
      </div>
    </article>
  );
}

export function HomeworkCard({
  homework,
  onUpload,
  onViewInstructions,
  onViewFeedback,
  onViewFile,
}: {
  homework: StudentHomeworkItem;
  onUpload: (homework: StudentHomeworkItem) => void;
  onViewInstructions: (homework: StudentHomeworkItem) => void;
  onViewFeedback: (homework: StudentHomeworkItem) => void;
  onViewFile?: (homework: StudentHomeworkItem) => void;
}) {
  const { t } = useDashboardLanguage();
  const needsUpload = homework.status === 'pending' || homework.status === 'overdue';
  const hasFile = Boolean(homework.filePath || homework.submissionUrl);

  return (
    <article className="student-homework-card">
      <div className="student-homework-card__header">
        <div>
          <h3>{t(homework.title)}</h3>
          <p>{t(homework.relatedClass)} - {homework.teacher}</p>
        </div>
        <StatusBadge label={homework.status} />
      </div>
      <p>{homework.instructions}</p>
      <div className="student-info-grid student-info-grid--compact">
        <span>{t('Due date')} <strong>{homework.dueDate}</strong></span>
        <span>{t('Submission')} <strong>{homework.submittedAt || t('Not submitted')}</strong></span>
        <span>{t('File')} <strong>{homework.fileName || t('No file uploaded')}</strong></span>
        <span>{t('Size')} <strong>{homework.fileSize ? `${(homework.fileSize / 1024 / 1024).toFixed(1)} MB` : '-'}</strong></span>
      </div>
      {homework.teacherFeedback && <div className="student-feedback-note">{homework.teacherFeedback}</div>}
      <div className="student-card-actions">
        <DashboardActionMenu
          primaryAction={{
            label: needsUpload ? 'Upload Homework' : homework.teacherFeedback ? 'View Feedback' : 'View Instructions',
            icon: <Icon name={needsUpload ? 'document' : homework.teacherFeedback ? 'message' : 'eye'} size={15} />,
            onClick: needsUpload ? () => onUpload(homework) : homework.teacherFeedback ? () => onViewFeedback(homework) : () => onViewInstructions(homework),
          }}
          actions={[
            { label: 'View Instructions', icon: <Icon name="eye" size={15} />, onClick: () => onViewInstructions(homework), hidden: !needsUpload && !homework.teacherFeedback },
            { label: 'View Feedback', icon: <Icon name="message" size={15} />, onClick: () => onViewFeedback(homework), hidden: !homework.teacherFeedback || !needsUpload },
            { label: 'View Submitted File', icon: <Icon name="eye" size={15} />, onClick: () => onViewFile?.(homework), hidden: !hasFile || !onViewFile },
            { label: 'Download Attachment', icon: <Icon name="download" size={15} />, onClick: () => openExternalLink(homework.attachmentUrl), hidden: !homework.attachmentUrl },
          ]}
        />
      </div>
    </article>
  );
}

export function ProgressSkillCard({ skill }: { skill: StudentSkillRating }) {
  const { t } = useDashboardLanguage();

  return (
    <article className="student-skill-card">
      <div>
        <strong>{t(skill.label)}</strong>
        <span>{skill.value}%</span>
      </div>
      <ProgressBar value={skill.value} label={t(skill.note)} />
    </article>
  );
}

export function MessageList({
  messages,
  selectedId,
  onSelect,
}: {
  messages: StudentMessage[];
  selectedId: string;
  onSelect: (message: StudentMessage) => void;
}) {
  const { t } = useDashboardLanguage();
  if (!messages.length) {
    return <EmptyState title="No messages in this tab" description="Messages from your teacher and academy team will appear here." />;
  }

  return (
    <div className="student-messages-list">
      {messages.map((message) => (
        <button
          key={message.id}
          className={`student-message-card ${selectedId === message.id ? 'is-selected' : ''}`}
          type="button"
          onClick={() => onSelect(message)}
        >
          <div>
            <strong>{message.sender}</strong>
            <span>{message.senderRole}</span>
          </div>
          <h3>{message.subject}</h3>
          <p>{message.preview}</p>
          <footer>
            <span>{message.dateTime}</span>
            <StatusBadge label={message.unread ? 'Unread' : 'Read'} tone={message.unread ? 'warning' : 'neutral'} />
          </footer>
          {message.relatedClass && <small>{t('Related class')}: {message.relatedClass}</small>}
        </button>
      ))}
    </div>
  );
}

export function MessageDetailPanel({ message, onReply }: { message: StudentMessage; onReply: () => void }) {
  const { t } = useDashboardLanguage();

  return (
    <div className="student-message-detail">
      <div className="student-message-detail__header">
        <div>
          <span>{message.senderRole}</span>
          <h2>{message.subject}</h2>
          <p>{message.sender} - {message.dateTime}</p>
        </div>
        <StatusBadge label={message.unread ? 'Unread' : 'Read'} tone={message.unread ? 'warning' : 'neutral'} />
      </div>
      <p>{message.body}</p>
      <div className="student-info-grid">
        <span>{t('Related class')} <strong>{message.relatedClass || '-'}</strong></span>
        <span>{t('Program')} <strong>{message.program || '-'}</strong></span>
        <span>{t('Sender role')} <strong>{t(message.senderRole)}</strong></span>
      </div>
      <ActionButton variant="secondary" onClick={onReply}>
        <Icon name="send" size={16} />
        {t('Reply')}
      </ActionButton>
    </div>
  );
}

export function ComposeMessageModal({
  to,
  subject,
  onSend,
  onClose,
}: {
  to: string;
  subject: string;
  onSend: (payload: { to: string; subject: string; message: string }) => void;
  onClose: () => void;
}) {
  const { t } = useDashboardLanguage();

  return (
    <StudentModal
      title="Compose Message"
      description="Send a note to your teacher or academy team."
      onClose={onClose}
      footer={(
        <ActionButton
          type="submit"
          form="student-compose-form"
        >
          <Icon name="send" size={16} />
          {t('Send Message')}
        </ActionButton>
      )}
    >
      <form
        id="student-compose-form"
        className="dashboard-form"
        onSubmit={(event) => {
          event.preventDefault();
          const formData = new FormData(event.currentTarget);
          onSend({
            to: String(formData.get('to') || to),
            subject: String(formData.get('subject') || subject),
            message: String(formData.get('message') || ''),
          });
        }}
      >
        <label>
          <span>{t('To')}</span>
          <select name="to" defaultValue={to}>
            <option value="Teacher">{t('Teacher')}</option>
            <option value="Academy Team">{t('Academy Team')}</option>
            <option value="Scheduling Team">{t('Scheduling Team')}</option>
            <option value="Finance Team">{t('Finance Team')}</option>
          </select>
        </label>
        <label>
          <span>{t('Subject')}</span>
          <input name="subject" defaultValue={subject} />
        </label>
        <label>
          <span>{t('Message')}</span>
          <textarea name="message" rows={5} placeholder={t('Write your message...')} required />
        </label>
      </form>
    </StudentModal>
  );
}

export function PaymentSummaryCard({ payment, onContact, onReceipt }: { payment: StudentPayment; onContact: () => void; onReceipt?: () => void }) {
  const { t } = useDashboardLanguage();

  return (
    <SectionCard title="Current Package" subtitle="View-only package and renewal summary" action={<StatusBadge label={payment.status} />}>
      <div className="student-payment-package">
        <div>
          <h3>{t(payment.packageName)}</h3>
          <p>{t('{{sessions}} sessions - {{remaining}} remaining', { sessions: payment.sessions, remaining: payment.remainingSessions })}</p>
        </div>
        <div className="student-payment-meter" style={{ '--sessions-left': `${Math.max(0, Math.min(100, (payment.remainingSessions / payment.sessions) * 100))}%` } as CSSProperties}>
          <span>{payment.remainingSessions}</span>
          <small>{t('left')}</small>
        </div>
      </div>
      <div className="student-info-grid">
        <span>{t('Start date')} <strong>{payment.startDate}</strong></span>
        <span>{t('Valid until')} <strong>{payment.validUntil}</strong></span>
        <span>{t('Next due date')} <strong>{payment.nextDueDate}</strong></span>
        <span>{t('Payment method')} <strong>{t(payment.method)}</strong></span>
      </div>
      <div className="student-card-actions">
        <DashboardActionMenu
          primaryAction={{ label: 'Contact Finance', icon: <Icon name="support" size={15} />, onClick: onContact }}
          actions={[
            { label: 'View Invoice', icon: <Icon name="eye" size={15} />, onClick: () => payment.invoiceUrl ? openExternalLink(payment.invoiceUrl) : onContact() },
            { label: payment.receiptUrl || payment.receiptFilePath ? 'Download Receipt' : 'Request Receipt', icon: <Icon name="download" size={15} />, onClick: () => payment.receiptUrl || payment.receiptFilePath ? (onReceipt ? onReceipt() : openExternalLink(payment.receiptUrl || '')) : onContact() },
            { label: 'Contact Academy to Pay', icon: <Icon name="support" size={15} />, onClick: onContact, hidden: payment.status === 'paid' },
          ]}
        />
      </div>
    </SectionCard>
  );
}

export function StudentTabs<T extends string>({
  tabs,
  activeTab,
  onChange,
}: {
  tabs: readonly T[];
  activeTab: T;
  onChange: (tab: T) => void;
}) {
  const { t } = useDashboardLanguage();

  return (
    <div className="student-message-tabs" role="tablist">
      {tabs.map((tab) => (
        <button key={tab} className={activeTab === tab ? 'is-active' : ''} type="button" role="tab" aria-selected={activeTab === tab} onClick={() => onChange(tab)}>
          {t(tab)}
        </button>
      ))}
    </div>
  );
}
