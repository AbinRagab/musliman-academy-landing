import { useState } from 'react';
import ActionButton from './ActionButton';
import TeacherSetupStatus from './scheduling/TeacherSetupStatus';
import type { LeadRecord, TeacherOption } from '../services/leadsService';
import { DashboardText, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';

export default function AssignTeacherModal({
  lead,
  teachers,
  selectedTeacherId,
  onSelectTeacher,
  onClose,
  onSave,
}: {
  lead: LeadRecord;
  teachers: TeacherOption[];
  selectedTeacherId: string;
  onSelectTeacher: (teacherId: string) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const { t } = useDashboardLanguage();
  // Same rule as the server: a fully set-up teacher must teach this lead's program in its language.
  const [blocked, setBlocked] = useState(false);

  return (
    <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={t('Assign teacher to {{name}}', { name: lead.full_name })}>
      <div className="dashboard-modal__panel">
        <div className="dashboard-card__header">
          <div>
            <h2>{t('Assign Teacher')}</h2>
            <p>{lead.full_name} - {lead.programName}</p>
          </div>
          <ActionButton variant="ghost" onClick={onClose}>{t('Close')}</ActionButton>
        </div>
        <div className="teacher-picker-list">
          {teachers.map((teacher) => (
            <label className="teacher-picker-card" key={teacher.id}>
              <input type="radio" name="teacher" checked={selectedTeacherId === teacher.id} onChange={() => onSelectTeacher(teacher.id)} />
              <span>
                <strong>{teacher.full_name}</strong>
                <small>{teacher.specialization}</small>
                <small>{teacher.languages?.join(', ')} - {teacher.availability}</small>
              </span>
              <em>{t('{{count}} students', { count: teacher.assignedStudents })}</em>
              <em>{t('{{count}} trials', { count: teacher.activeTrialLoad })}</em>
            </label>
          ))}
        </div>
        {selectedTeacherId && <TeacherSetupStatus teacherId={selectedTeacherId} learner={{ leadId: lead.id }} onBlockedChange={setBlocked} />}
        <div className="dashboard-form-actions">
          <ActionButton variant="copper" onClick={onSave} disabled={Boolean(selectedTeacherId) && blocked}><DashboardText>Save Teacher</DashboardText></ActionButton>
          <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
        </div>
      </div>
    </div>
  );
}
