import { Link, Navigate, Route, Routes } from 'react-router-dom';
import { lazy, Suspense, type ReactNode } from 'react';
import {
  AuthProvider,
  adminAreaRoles,
  getDashboardPath,
  studentRoles,
  teacherRoles,
  useAuth,
  type AuthRole,
} from './auth/AuthProvider';
import ProtectedRoute from './auth/ProtectedRoute';
import { adminAreaAccess } from './auth/accessControl';
import DashboardLayout from './layouts/DashboardLayout';
import EmptyState from './components/EmptyState';
import type { DashboardRole } from './types';
import { DashboardText, DashboardLanguageProvider, useDashboardLanguage } from './i18n/DashboardLanguageProvider';
import './styles/tokens.css';
import './styles/dashboard.css';
import './styles/dashboard-i18n.css';
import './styles/academy-ops.css';
import './styles/timetable.css';
import './styles/navigation.css';
import './styles/design-system.css';
import './styles/admissions.css';
import './styles/people.css';

const AccountsRolesPage = lazy(() => import('./admin/AccountsRolesPage'));
const AdminCompliancePage = lazy(() => import('./admin/AdminCompliancePage'));
const TodayWorkspace = lazy(() => import('./admin/today/TodayWorkspace'));
const AdminSectionPage = lazy(() => import('./admin/AdminSectionPage'));
const StudentsWorkspace = lazy(() => import('./admin/students/StudentsWorkspace'));
const TeachersWorkspace = lazy(() => import('./admin/teachers/TeachersWorkspace'));
const AdmissionsPage = lazy(() => import('./admin/admissions/AdmissionsPage'));
const SessionDetailPage = lazy(() => import('./admin/SessionDetailPage'));
const PayrollPage = lazy(() => import('./admin/PayrollPage'));
const TimetablePage = lazy(() => import('./admin/TimetablePage'));
const TeacherProfilePage = lazy(() => import('./admin/TeacherProfilePage'));
const TeacherOnboardingPage = lazy(() => import('./admin/TeacherOnboardingPage'));
const TeacherSessionsPage = lazy(() => import('./teacher/TeacherSessionsPage'));
const TeacherEarningsPage = lazy(() => import('./teacher/TeacherEarningsPage'));
const GuestJoinPage = lazy(() => import('./GuestJoinPage'));
const LoginPage = lazy(() => import('./auth/pages/LoginPage'));
const StudentAttendance = lazy(() => import('./student/StudentAttendance'));
const StudentClasses = lazy(() => import('./student/StudentClasses'));
const StudentDashboard = lazy(() => import('./student/StudentDashboard'));
const StudentFreeTrial = lazy(() => import('./student/StudentFreeTrial'));
const StudentHomework = lazy(() => import('./student/StudentHomework'));
const StudentMessages = lazy(() => import('./student/StudentMessages'));
const StudentPayments = lazy(() => import('./student/StudentPayments'));
const StudentProfile = lazy(() => import('./student/StudentProfile'));
const StudentProgress = lazy(() => import('./student/StudentProgress'));
const StudentRecordPage = lazy(() => import('./student/StudentRecordPage'));
const StudentSchedule = lazy(() => import('./student/StudentSchedule'));
const StudentSettings = lazy(() => import('./student/StudentSettings'));
const TeacherDashboard = lazy(() => import('./teacher/TeacherDashboard'));
// Development only: the dynamic import is dropped from production builds.
const ComponentGallery = import.meta.env.DEV ? lazy(() => import('./dev/ComponentGallery')) : null;
const TeacherSectionPage = lazy(() => import('./teacher/TeacherSectionPage'));

function DashboardPageFallback() {
  const { t } = useDashboardLanguage();
  return (
    <div className="dashboard-loading" role="status" aria-live="polite">
      {t('Loading dashboard section')}
    </div>
  );
}

// Unknown section URL inside a portal: a plain not-found state with a way back (audit B-6.9f).
function SectionUnavailable({ role }: { role: DashboardRole }) {
  return (
    <EmptyState
      headingLevel={1}
      title="Page not found"
      description="This page does not exist or has moved. Use the menu, or go back to your home page."
      action={
        <Link className="dashboard-action dashboard-action--secondary" to={getDashboardPath(role)}>
          <DashboardText>Go to home page</DashboardText>
        </Link>
      }
    />
  );
}

function DashboardIndex() {
  const { role } = useAuth();

  return <Navigate to={getDashboardPath(role)} replace />;
}

function ProtectedDashboardShell({
  allowedRoles,
  layoutRole,
}: {
  allowedRoles: AuthRole[];
  layoutRole: DashboardRole;
}) {
  return (
    <ProtectedRoute allowedRoles={allowedRoles}>
      <DashboardLayout role={layoutRole} />
    </ProtectedRoute>
  );
}

function ProtectedPage({ allowedRoles, children }: { allowedRoles: AuthRole[]; children: ReactNode }) {
  return <ProtectedRoute allowedRoles={allowedRoles}>{children}</ProtectedRoute>;
}

export default function DashboardRoutes() {
  return (
    <DashboardLanguageProvider>
      <AuthProvider>
        <Suspense fallback={<DashboardPageFallback />}>
          <Routes>
            <Route
              index
              element={
                <ProtectedRoute allowedRoles={[...adminAreaRoles, ...teacherRoles, ...studentRoles]}>
                  <DashboardIndex />
                </ProtectedRoute>
              }
            />
            <Route path="login" element={<LoginPage />} />
            {/* Public guest landing page for one session (no account needed). */}
            <Route path="join/:token" element={<GuestJoinPage />} />
            <Route path="admin" element={<ProtectedDashboardShell allowedRoles={adminAreaRoles} layoutRole="admin" />}>
              {ComponentGallery && <Route path="dev/components" element={<ComponentGallery />} />}
              <Route
                index
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.dashboard]}>
                    <TodayWorkspace />
                  </ProtectedPage>
                }
              />
              <Route
                path="accounts"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.accounts]}>
                    <AccountsRolesPage />
                  </ProtectedPage>
                }
              />
              <Route
                path="operations"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.operations]}>
                    {/* Phase 3: the old Operations URL opens the same Today workspace (its own route guard is kept). */}
                    <TodayWorkspace />
                  </ProtectedPage>
                }
              />
              <Route
                path="sessions/:classId"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.sessions]}>
                    <SessionDetailPage />
                  </ProtectedPage>
                }
              />
              <Route
                path="timetable"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.timetable]}>
                    <TimetablePage scope="staff" />
                  </ProtectedPage>
                }
              />
              <Route
                path="payroll"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.payroll]}>
                    <PayrollPage />
                  </ProtectedPage>
                }
              />
              <Route
                path="teachers/new"
                element={
                  <ProtectedPage allowedRoles={['super_admin', 'admin']}>
                    <TeacherOnboardingPage />
                  </ProtectedPage>
                }
              />
              <Route
                path="teachers/:teacherId"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.teachers]}>
                    <TeacherProfilePage />
                  </ProtectedPage>
                }
              />
              <Route
                path="leads"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.leads]}>
                    <AdmissionsPage queueId="student" />
                  </ProtectedPage>
                }
              />
              <Route
                path="leads/training"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.leads]}>
                    <AdmissionsPage queueId="training" />
                  </ProtectedPage>
                }
              />
              <Route
                path="students"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.students]}>
                    <StudentsWorkspace />
                  </ProtectedPage>
                }
              />
              <Route
                path="students/:studentId"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.students]}>
                    <StudentRecordPage portalRole="admin" />
                  </ProtectedPage>
                }
              />
              <Route
                path="students/:studentId/payments"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.studentPayments]}>
                    <StudentRecordPage portalRole="admin" initialTab="payments" />
                  </ProtectedPage>
                }
              />
              <Route
                path="teachers"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.teachers]}>
                    <TeachersWorkspace />
                  </ProtectedPage>
                }
              />
              <Route
                path="free-trials"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.freeTrials]}>
                    <AdminSectionPage section="free-trials" />
                  </ProtectedPage>
                }
              />
              <Route
                path="classes"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.classes]}>
                    <AdminSectionPage section="classes" />
                  </ProtectedPage>
                }
              />
              <Route
                path="attendance"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.attendance]}>
                    <AdminSectionPage section="attendance" />
                  </ProtectedPage>
                }
              />
              <Route
                path="compliance"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.compliance]}>
                    <AdminCompliancePage />
                  </ProtectedPage>
                }
              />
              <Route
                path="payments"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.payments]}>
                    <AdminSectionPage section="payments" />
                  </ProtectedPage>
                }
              />
              <Route
                path="reports"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.reports]}>
                    <AdminSectionPage section="reports" />
                  </ProtectedPage>
                }
              />
              <Route
                path="settings"
                element={
                  <ProtectedPage allowedRoles={[...adminAreaAccess.settings]}>
                    <AdminSectionPage section="settings" />
                  </ProtectedPage>
                }
              />
              <Route path=":section" element={<SectionUnavailable role="admin" />} />
            </Route>
            <Route
              path="student"
              element={<ProtectedDashboardShell allowedRoles={studentRoles} layoutRole="student" />}
            >
              <Route index element={<StudentDashboard />} />
              <Route path="schedule" element={<StudentSchedule />} />
              <Route path="timetable" element={<TimetablePage scope="student" />} />
              <Route path="classes" element={<StudentClasses />} />
              <Route path="free-trial" element={<StudentFreeTrial />} />
              <Route path="attendance" element={<StudentAttendance />} />
              <Route path="homework" element={<StudentHomework />} />
              <Route path="progress" element={<StudentProgress />} />
              <Route path="messages" element={<StudentMessages />} />
              <Route path="payments" element={<StudentPayments />} />
              <Route path="profile" element={<StudentProfile />} />
              <Route path="settings" element={<StudentSettings />} />
              <Route path=":section" element={<SectionUnavailable role="student" />} />
            </Route>
            <Route
              path="teacher"
              element={<ProtectedDashboardShell allowedRoles={teacherRoles} layoutRole="teacher" />}
            >
              <Route index element={<TeacherDashboard />} />
              <Route path="students" element={<TeacherSectionPage section="students" />} />
              <Route path="students/:studentId" element={<StudentRecordPage portalRole="teacher" />} />
              <Route path="free-trials" element={<TeacherSectionPage section="free-trials" />} />
              <Route path="sessions" element={<TeacherSessionsPage />} />
              <Route path="timetable" element={<TimetablePage scope="teacher" />} />
              <Route path="earnings" element={<TeacherEarningsPage />} />
              <Route path="schedule" element={<TeacherSectionPage section="schedule" />} />
              <Route path="classes" element={<TeacherSectionPage section="classes" />} />
              <Route path="attendance" element={<TeacherSectionPage section="attendance" />} />
              <Route path="evaluations" element={<TeacherSectionPage section="evaluations" />} />
              <Route path="reports" element={<TeacherSectionPage section="reports" />} />
              <Route path="messages" element={<TeacherSectionPage section="messages" />} />
              <Route path="profile" element={<TeacherSectionPage section="profile" />} />
              <Route path="settings" element={<TeacherSectionPage section="settings" />} />
              <Route path=":section" element={<SectionUnavailable role="teacher" />} />
            </Route>
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </Suspense>
      </AuthProvider>
    </DashboardLanguageProvider>
  );
}
