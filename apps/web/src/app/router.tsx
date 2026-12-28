import * as React from 'react';
import type { Role } from '@clinicq/shared';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { NotFoundPage } from '@/components/common/StatusFeedback';
import { CardSkeleton } from '@/components/ui/skeleton';
import { MyAppointments } from '@/features/appointments/MyAppointments';
import { OtpLogin } from '@/features/auth/OtpLogin';
import { StaffLogin } from '@/features/auth/StaffLogin';
import { homeRouteForRole, useAuth } from '@/features/auth/useAuth';
import { ClinicList } from '@/features/booking/ClinicList';
import { DoctorList } from '@/features/booking/DoctorList';
import { SlotPickerPage } from '@/features/booking/SlotPickerPage';
import { LiveToken } from '@/features/tracking/LiveToken';

const DesignSystemPage = React.lazy(() =>
  import('@/features/design/DesignSystemPage').then((m) => ({ default: m.DesignSystemPage })),
);
const WaitingRoomScreen = React.lazy(() =>
  import('@/features/board/WaitingRoomScreen').then((m) => ({ default: m.WaitingRoomScreen })),
);
const PassReceiptPage = React.lazy(() =>
  import('@/features/receipt/PassReceiptPage').then((m) => ({ default: m.PassReceiptPage })),
);
const QueueBoard = React.lazy(() =>
  import('@/features/dashboard/QueueBoard').then((m) => ({ default: m.QueueBoard })),
);
const DoctorsPage = React.lazy(() =>
  import('@/features/admin/DoctorsPage').then((m) => ({ default: m.DoctorsPage })),
);
const ScheduleEditor = React.lazy(() =>
  import('@/features/admin/ScheduleEditor').then((m) => ({ default: m.ScheduleEditor })),
);
const LeaveCalendar = React.lazy(() =>
  import('@/features/admin/LeaveCalendar').then((m) => ({ default: m.LeaveCalendar })),
);
const NotificationCentrePage = React.lazy(() =>
  import('@/features/notifications/NotificationCentrePage').then((m) => ({
    default: m.NotificationCentrePage,
  })),
);
const AnalyticsPage = React.lazy(() =>
  import('@/features/admin/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })),
);
const SystemHealthPage = React.lazy(() =>
  import('@/features/admin/SystemHealthPage').then((m) => ({ default: m.SystemHealthPage })),
);
const ClinicSettingsPage = React.lazy(() =>
  import('@/features/admin/ClinicSettingsPage').then((m) => ({ default: m.ClinicSettingsPage })),
);
const SystemAdminPage = React.lazy(() =>
  import('@/features/admin/SystemAdminPage').then((m) => ({ default: m.SystemAdminPage })),
);

function PageFallback() {
  return (
    <div className="mx-auto max-w-md p-8">
      <CardSkeleton />
    </div>
  );
}

function RequireRoleRoute({
  roles,
  loginPath = '/login',
  children,
}: {
  roles: Role[];
  loginPath?: string;
  children: React.ReactNode;
}) {
  const { user, isBootstrapping } = useAuth();

  if (isBootstrapping) return <PageFallback />;
  if (!user) return <Navigate to={loginPath} replace />;
  if (!roles.includes(user.role)) return <Navigate to={homeRouteForRole(user.role)} replace />;
  return <>{children}</>;
}

function RootRedirect() {
  const { user, isBootstrapping } = useAuth();
  if (isBootstrapping) return <PageFallback />;
  if (user) return <Navigate to={homeRouteForRole(user.role)} replace />;
  return <Navigate to="/book" replace />;
}

export function AppRouter() {
  return (
    <BrowserRouter>
      <React.Suspense fallback={<PageFallback />}>
        <Routes>
          <Route path="/" element={<RootRedirect />} />
          <Route path="/design" element={<DesignSystemPage />} />

          {/* Public Auth & Waiting-Room TV Screen */}
          <Route path="/login" element={<OtpLogin />} />
          <Route path="/staff/login" element={<StaffLogin />} />
          <Route path="/pass" element={<PassReceiptPage />} />
          <Route path="/board/:clinicSlug" element={<WaitingRoomScreen />} />

          {/* Public browsing + Patient booking & live token */}
          <Route path="/book" element={<ClinicList />} />
          <Route path="/book/:clinicId" element={<DoctorList />} />
          <Route path="/book/:clinicId/doctor/:doctorId" element={<SlotPickerPage />} />

          <Route
            path="/appointments"
            element={
              <RequireRoleRoute roles={['patient']} loginPath="/login">
                <MyAppointments />
              </RequireRoleRoute>
            }
          />
          <Route
            path="/live"
            element={
              <RequireRoleRoute roles={['patient']} loginPath="/login">
                <LiveToken />
              </RequireRoleRoute>
            }
          />
          <Route
            path="/notifications"
            element={
              <RequireRoleRoute roles={['patient']} loginPath="/login">
                <NotificationCentrePage />
              </RequireRoleRoute>
            }
          />

          {/* Staff Queue Dashboard */}
          <Route
            path="/staff/queue"
            element={
              <RequireRoleRoute
                roles={['doctor', 'receptionist', 'admin']}
                loginPath="/staff/login"
              >
                <QueueBoard />
              </RequireRoleRoute>
            }
          />
          <Route
            path="/staff/analytics"
            element={
              <RequireRoleRoute roles={['doctor', 'admin']} loginPath="/staff/login">
                <AnalyticsPage />
              </RequireRoleRoute>
            }
          />

          {/* Clinic Admin Screens */}
          <Route
            path="/admin/clinic"
            element={
              <RequireRoleRoute roles={['admin']} loginPath="/staff/login">
                <ClinicSettingsPage />
              </RequireRoleRoute>
            }
          />
          <Route
            path="/admin/system-health"
            element={
              <RequireRoleRoute roles={['admin', 'system_admin']} loginPath="/staff/login">
                <SystemHealthPage />
              </RequireRoleRoute>
            }
          />
          <Route
            path="/system-admin"
            element={
              <RequireRoleRoute roles={['system_admin']} loginPath="/staff/login">
                <SystemAdminPage />
              </RequireRoleRoute>
            }
          />
          <Route
            path="/admin/doctors"
            element={
              <RequireRoleRoute roles={['admin']} loginPath="/staff/login">
                <DoctorsPage />
              </RequireRoleRoute>
            }
          />
          <Route
            path="/admin/schedules"
            element={
              <RequireRoleRoute roles={['admin']} loginPath="/staff/login">
                <ScheduleEditor />
              </RequireRoleRoute>
            }
          />
          <Route
            path="/admin/leaves"
            element={
              <RequireRoleRoute roles={['admin', 'doctor']} loginPath="/staff/login">
                <LeaveCalendar />
              </RequireRoleRoute>
            }
          />

          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </React.Suspense>
    </BrowserRouter>
  );
}
