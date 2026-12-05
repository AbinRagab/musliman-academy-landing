import { useState } from 'react';
import ActionButton from './ActionButton';
import TeacherSetupStatus from './scheduling/TeacherSetupStatus';
import type { LeadRecord, TeacherOption } from '../services/leadsService';
import { DashboardText, useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { ProgramName } from '../i18n/CatalogText';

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
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase();
  const shown = needle ? teachers.filter((teacher) => teacher.full_name.toLocaleLowerCase().includes(needle) || teacher.id === selectedTeacherId) : teachers;

  return (
    <div className="dashboard-modal" role="dialog" aria-modal="true" aria-label={t('Assign teacher to {{name}}', { name: lead.full_name })}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}>
      <div className="dashboard-modal__panel">
        <div className="dashboard-card__header">
          <div>
            <h2>{t('Assign Teacher')}</h2>
            <p><bdi>{lead.full_name}</bdi> - <ProgramName id={lead.program_id} name={lead.programName} /></p>
          </div>
          <ActionButton variant="ghost" onClick={onClose}>{t('Close')}</ActionButton>
        </div>
        {teachers.length > 6 && (
          <label className="teacher-search">
            <span>{t('Find a teacher')}</span>
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t('Type part of a name')} />
          </label>
        )}
        <div className="teacher-picker-list">
          {needle && shown.length === 0 && <p className="academy-muted">{t('No teacher name contains “{{query}}”.', { query })}</p>}
          {shown.map((teacher) => (
            <label className="teacher-picker-card" key={teacher.id}>
              <input type="radio" name="teacher" checked={selectedTeacherId === teacher.id} onChange={() => onSelectTeacher(teacher.id)} />
              <span>
                <strong><bdi>{teacher.full_name}</bdi></strong>
                <small>{teacher.specialization}</small>
                <small>{teacher.languages?.join(', ')} - {teacher.availability}</small>
              </span>
              <em>{t('{{count}} students', { count: teacher.assignedStudents })}</em>
              <em>{t('{{count}} trials', { count: teacher.activeTrialLoad })}</em>
            </label>
          ))}
        </div>
        {/* Kept in view under a long list: the chosen teacher, what their records do not confirm, and Save. */}
        <div className="teacher-picker-footer">
          {selectedTeacherId && <p className="teacher-picker-footer__chosen">{t('Selected')}: <strong><bdi>{teachers.find((teacher) => teacher.id === selectedTeacherId)?.full_name}</bdi></strong></p>}
          {selectedTeacherId && <TeacherSetupStatus teacherId={selectedTeacherId} learner={{ leadId: lead.id }} onBlockedChange={setBlocked} />}
          <div className="dashboard-form-actions">
            <ActionButton variant="copper" onClick={onSave} disabled={Boolean(selectedTeacherId) && blocked}><DashboardText>Save Teacher</DashboardText></ActionButton>
            <ActionButton variant="secondary" onClick={onClose}><DashboardText>Cancel</DashboardText></ActionButton>
          </div>
        </div>
      </div>
    </div>
  );
}
