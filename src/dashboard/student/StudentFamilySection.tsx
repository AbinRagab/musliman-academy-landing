import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ActionButton from '../components/ActionButton';
import { Button } from '../components/ui';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import { useDashboardLanguage } from '../i18n/DashboardLanguageProvider';
import { formatDate } from '../i18n/format';
import {
  FamilyUnavailable,
  familyErrorMessage,
  getStudentFamily,
  setGuardianRoles,
  unlinkGuardian,
  type FamilyLink,
  type StudentFamily,
} from '../services/familyService';
import { GuardianFamilyDrawer, LinkGuardianDrawer, ReasonDrawer } from './FamilyDrawers';

const EVENT_LABEL: Record<string, string> = {
  created_direct: 'Student added directly',
  guardian_linked: 'Guardian linked',
  guardian_unlinked: 'Guardian unlinked',
  guardian_roles_changed: 'Primary contact or payer changed',
};

type Pending = { kind: 'unlink' | 'primary' | 'payer_on' | 'payer_off'; link: FamilyLink } | null;

/**
 * Phase 5C: the family of one student on the unified profile (anchor #family). Many guardians per learner, the
 * guardian's other learners, one primary contact and at most one payer. Every change needs a reason and is kept in
 * the history. Linking never creates an account or grants access (owner clarification 1).
 */
export default function StudentFamilySection({ studentId, studentName }: { studentId: string; studentName: string }) {
  const { t, language } = useDashboardLanguage();
  const [family, setFamily] = useState<StudentFamily | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading');
  const [error, setError] = useState('');
  const [linking, setLinking] = useState<false | 'new' | 'confirm'>(false);
  const [pending, setPending] = useState<Pending>(null);
  const [guardianView, setGuardianView] = useState<string | null>(null);

  const load = useCallback(() => {
    getStudentFamily(studentId)
      .then((result) => { setFamily(result); setState('ready'); })
      .catch((loadError) => {
        if (loadError instanceof FamilyUnavailable) { setState('unavailable'); return; }
        setError(familyErrorMessage(loadError));
        setState('error');
      });
  }, [studentId]);
  useEffect(load, [load]);

  // Arriving from a readiness link (#family): bring the section into view.
  useEffect(() => {
    if (state === 'ready' && window.location.hash === '#family') document.getElementById('family')?.scrollIntoView({ block: 'start' });
  }, [state]);

  if (state === 'unavailable') return null;

  const done = () => { setLinking(false); setPending(null); load(); };
  const when = (value: string) => formatDate(value, undefined, language);
  const childWithoutGuardian = family?.learner_type === 'child' && family.links.length === 0;

  return (
    <section id="family" className="family-section" aria-label={t('Family')}>
      <SectionCard
        title="Family"
        subtitle="Guardians, the primary contact and the payer. Linking never creates an account or gives access to this record."
        action={state === 'ready' ? <ActionButton variant="secondary" onClick={() => setLinking('new')}>{t('Link a guardian')}</ActionButton> : undefined}
      >
        {state === 'loading' && <p className="academy-note">{t('Loading…')}</p>}
        {state === 'error' && <p className="dashboard-inline-error" role="alert">{t(error)}</p>}
        {family && (
          <>
            {childWithoutGuardian && <p className="academy-warning">{t('A child needs a guardian before the student is ready.')}</p>}
            {family.unconfirmed_guardian && (
              <p className="family-unconfirmed">
                {t('Guardian recorded before family links: {{name}}. Confirm to link them.', { name: family.unconfirmed_guardian.full_name })}
                {' '}<Button variant="secondary" size="sm" onClick={() => setLinking('confirm')}>{t('Confirm link')}</Button>
              </p>
            )}
            {family.links.length === 0 && !family.unconfirmed_guardian && <p>{t('No guardian linked.')}</p>}
            <ul className="family-links">
              {family.links.map((link) => (
                <li key={link.id} className="family-link">
                  <div className="family-link__head">
                    <button type="button" className="family-link__name" onClick={() => setGuardianView(link.guardian_id)}>{link.full_name}</button>
                    {link.relationship && <span>{link.relationship}</span>}
                    {link.primary && <StatusBadge label="Primary contact" tone="info" />}
                    {link.payer && <StatusBadge label="Payer" tone="success" />}
                  </div>
                  <p className="family-link__contact">
                    {link.email && <bdi dir="ltr">{link.email}</bdi>}
                    {link.email && link.phone && ' · '}
                    {link.phone && <bdi dir="ltr">{link.phone}</bdi>}
                    {' · '}{t(link.has_account ? 'Has a dashboard account (no access through this link)' : 'No dashboard account')}
                  </p>
                  {link.siblings.length > 0 && (
                    <p className="family-link__siblings">
                      {t('Also guardian of')}{': '}
                      {link.siblings.map((sibling, index) => (
                        <span key={sibling.student_id}>{index > 0 && '، '}<Link to={`/dashboard/admin/students/${sibling.student_id}`}>{sibling.name || t('Student')}</Link></span>
                      ))}
                    </p>
                  )}
                  <div className="family-link__actions">
                    {!link.primary && <Button variant="ghost" size="sm" onClick={() => setPending({ kind: 'primary', link })}>{t('Make primary contact')}</Button>}
                    {link.payer
                      ? <Button variant="ghost" size="sm" onClick={() => setPending({ kind: 'payer_off', link })}>{t('Remove as payer')}</Button>
                      : <Button variant="ghost" size="sm" onClick={() => setPending({ kind: 'payer_on', link })}>{t('Make payer')}</Button>}
                    <Button variant="ghost" size="sm" onClick={() => setPending({ kind: 'unlink', link })}>{t('Unlink')}</Button>
                  </div>
                </li>
              ))}
            </ul>
            {family.history.length > 0 && (
              <details className="family-history">
                <summary>{t('Student history ({{count}})', { count: family.history.length })}</summary>
                <ol>
                  {family.history.map((event, index) => (
                    <li key={`${event.at}-${index}`}>
                      <time>{when(event.at)}</time> · <strong>{t(EVENT_LABEL[event.kind] || event.kind)}</strong>
                      {event.actor && <> · {event.actor}</>}
                      {event.reason && <> · <bdi>{event.reason}</bdi></>}
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </>
        )}
      </SectionCard>

      {linking && (
        <LinkGuardianDrawer
          studentId={studentId}
          studentName={studentName}
          prefill={linking === 'confirm' && family?.unconfirmed_guardian ? { guardian_id: family.unconfirmed_guardian.guardian_id, full_name: family.unconfirmed_guardian.full_name } : null}
          onClose={() => setLinking(false)}
          onLinked={done}
        />
      )}
      {pending && (
        <ReasonDrawer
          title={pending.kind === 'unlink' ? 'Unlink guardian' : pending.kind === 'primary' ? 'Make primary contact' : pending.kind === 'payer_on' ? 'Make payer' : 'Remove as payer'}
          subtitle={pending.link.full_name}
          description={pending.kind === 'unlink'
            ? 'The link is ended, not deleted: the history keeps who linked and unlinked this guardian and why.'
            : pending.kind === 'primary' ? 'This guardian becomes the primary contact; the current primary contact stays linked.'
              : pending.kind === 'payer_on' ? 'This guardian becomes the payer; any other payer for this student is cleared.'
                : 'This student will have no designated payer until one is chosen.'}
          confirmLabel={pending.kind === 'unlink' ? 'Unlink' : 'Save'}
          onClose={() => setPending(null)}
          onConfirm={async (reason) => {
            if (pending.kind === 'unlink') await unlinkGuardian(pending.link.id, reason);
            else if (pending.kind === 'primary') await setGuardianRoles(pending.link.id, { primary: true, payer: null, reason });
            else await setGuardianRoles(pending.link.id, { primary: null, payer: pending.kind === 'payer_on', reason });
            done();
          }}
        />
      )}
      {guardianView && <GuardianFamilyDrawer guardianId={guardianView} onClose={() => setGuardianView(null)} />}
    </section>
  );
}
