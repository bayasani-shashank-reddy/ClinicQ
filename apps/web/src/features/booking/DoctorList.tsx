import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, Clock, Stethoscope } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { EmptyState, ErrorState } from '@/components/common/StatusFeedback';
import { PatientLayout } from '@/components/layout/PatientLayout';
import { Card, CardContent } from '@/components/ui/card';
import { CardSkeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/api';

export interface PublicDoctorDto {
  id: string;
  clinicId: string;
  name: string;
  specialization: string;
  slotMinutes: number;
  avgConsultMinutes: number;
}

export function DoctorList() {
  const { clinicId = '' } = useParams();
  const { t } = useTranslation();

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['clinic-doctors', clinicId],
    queryFn: () =>
      apiFetch<{
        clinic: { id: string; name: string; timezone: string; slug: string };
        doctors: PublicDoctorDto[];
      }>(`/clinics/${clinicId}/doctors`),
    enabled: Boolean(clinicId),
  });

  return (
    <PatientLayout>
      <div className="space-y-4">
        <Link
          to="/book"
          className="inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-brand hover:underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>{t('app.back')}</span>
        </Link>

        <div>
          <h1 className="text-2xl font-bold text-ink-primary">{t('booking.selectDoctor')}</h1>
          {data?.clinic && (
            <p className="mt-1 text-sm font-medium text-ink-secondary">{data.clinic.name}</p>
          )}
        </div>

        {isLoading && (
          <div className="space-y-3">
            <CardSkeleton />
            <CardSkeleton />
          </div>
        )}

        {isError && (
          <ErrorState
            message={error instanceof Error ? error.message : t('booking.loadDoctorsError')}
            onRetry={() => void refetch()}
          />
        )}

        {!isLoading && !isError && data?.doctors.length === 0 && (
          <EmptyState
            title={t('booking.noDoctors')}
            icon={<Stethoscope className="h-6 w-6" aria-hidden="true" />}
          />
        )}

        <div className="space-y-3">
          {data?.doctors.map((doctor) => (
            <Link
              key={doctor.id}
              to={`/book/${clinicId}/doctor/${doctor.id}`}
              state={{ clinic: data.clinic, doctor }}
              className="group block"
            >
              <Card className="transition-all hover:border-brand hover:shadow-elevated">
                <CardContent className="flex items-center gap-4 p-5">
                  <div
                    aria-hidden="true"
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-brand-border bg-brand-soft text-brand"
                  >
                    <Stethoscope className="h-6 w-6" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <h2 className="text-lg font-bold text-ink-primary transition-colors group-hover:text-brand">
                      {doctor.name}
                    </h2>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-semibold text-brand">
                        {doctor.specialization}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-ink-secondary">
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t('booking.slotMin', { minutes: doctor.slotMinutes })}</span>
                      </span>
                    </div>
                  </div>
                  <ChevronRight
                    className="h-5 w-5 shrink-0 text-ink-tertiary transition-transform group-hover:translate-x-0.5 group-hover:text-brand"
                    aria-hidden="true"
                  />
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      </div>
    </PatientLayout>
  );
}
