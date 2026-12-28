import { useQuery } from '@tanstack/react-query';
import { Activity, Building2, ShieldAlert, Users } from 'lucide-react';
import { ErrorState } from '@/components/common/StatusFeedback';
import { StaffLayout } from '@/components/layout/StaffLayout';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CardSkeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/api';

interface PlatformOverviewDto {
  clinicCount: number;
  activeDoctorCount: number;
  patientCount: number;
  staffCount: number;
  todayAppointments: number;
  dlqCount: number;
  timestamp: string;
}

interface PlatformClinicDto {
  id: string;
  name: string;
  slug: string;
  address: string;
  phone: string;
  timezone: string;
  _count: { doctors: number; appointments: number; users: number };
}

interface PlatformUserDto {
  id: string;
  role: string;
  name: string;
  email: string | null;
  phone: string;
  isActive: boolean;
  clinic: { name: string; slug: string } | null;
}

export function SystemAdminPage() {
  const overviewQuery = useQuery({
    queryKey: ['platform-overview'],
    queryFn: () => apiFetch<PlatformOverviewDto>('/admin/platform/overview'),
  });

  const clinicsQuery = useQuery({
    queryKey: ['platform-clinics'],
    queryFn: () => apiFetch<{ clinics: PlatformClinicDto[] }>('/admin/platform/clinics'),
  });

  const usersQuery = useQuery({
    queryKey: ['platform-users'],
    queryFn: () => apiFetch<{ users: PlatformUserDto[] }>('/admin/platform/users'),
  });

  return (
    <StaffLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-2xl font-bold text-ink-primary">Platform Operations Control</h1>
            <p className="text-sm text-ink-secondary">
              Cross-clinic system governance for ClinicQ platform administrators.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-3 py-1 text-xs font-bold uppercase text-brand">
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            <span>system_admin</span>
          </span>
        </div>

        {overviewQuery.isLoading && <CardSkeleton />}
        {overviewQuery.isError && (
          <ErrorState
            message={overviewQuery.error instanceof Error ? overviewQuery.error.message : 'Error'}
            onRetry={() => void overviewQuery.refetch()}
          />
        )}

        {overviewQuery.data && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Card>
              <CardContent className="p-4">
                <p className="text-xs font-semibold uppercase text-ink-secondary">Clinics</p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums">
                  {overviewQuery.data.clinicCount}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs font-semibold uppercase text-ink-secondary">Active Doctors</p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums text-brand">
                  {overviewQuery.data.activeDoctorCount}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs font-semibold uppercase text-ink-secondary">Clinic Staff</p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums">
                  {overviewQuery.data.staffCount}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs font-semibold uppercase text-ink-secondary">Patients</p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums">
                  {overviewQuery.data.patientCount}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs font-semibold uppercase text-ink-secondary">Upcoming Appts</p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums">
                  {overviewQuery.data.todayAppointments}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-4">
                <p className="text-xs font-semibold uppercase text-ink-secondary">Outbox DLQ</p>
                <p className="mt-1 text-2xl font-extrabold tabular-nums text-amber-700">
                  {overviewQuery.data.dlqCount}
                </p>
              </CardContent>
            </Card>
          </div>
        )}

        <div className="grid gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Building2 className="h-4 w-4 text-brand" aria-hidden="true" />
                <span>Registered Clinics</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2.5 text-sm">
              {clinicsQuery.data?.clinics.map((c) => (
                <div
                  key={c.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-slate-200 p-3"
                >
                  <div>
                    <p className="font-bold text-ink-primary">{c.name}</p>
                    <p className="text-xs text-ink-secondary">
                      /{c.slug} · {c.timezone} · {c.phone}
                    </p>
                  </div>
                  <div className="text-right text-xs font-medium text-ink-secondary">
                    <p>{c._count.doctors} doctors</p>
                    <p>{c._count.appointments} appts</p>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Users className="h-4 w-4 text-brand" aria-hidden="true" />
                <span>Platform Operators &amp; Staff</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="max-h-96 space-y-2 overflow-y-auto text-sm">
              {usersQuery.data?.users.map((u) => (
                <div
                  key={u.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-slate-200 p-3"
                >
                  <div>
                    <p className="font-semibold text-ink-primary">
                      {u.name}{' '}
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] uppercase text-ink-secondary">
                        {u.role}
                      </span>
                    </p>
                    <p className="text-xs text-ink-secondary">
                      {u.email ?? u.phone} · {u.clinic?.name ?? 'Global Platform'}
                    </p>
                  </div>
                  <span
                    className={
                      u.isActive
                        ? 'inline-flex items-center gap-1 rounded-full bg-green-50 px-2.5 py-0.5 text-xs font-semibold text-green-800'
                        : 'rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-600'
                    }
                  >
                    <Activity className="h-3 w-3" aria-hidden="true" />
                    {u.isActive ? 'active' : 'inactive'}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </StaffLayout>
  );
}
