import { useQuery } from '@tanstack/react-query';
import { Building2, ChevronRight, MapPin, Phone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { EmptyState, ErrorState } from '@/components/common/StatusFeedback';
import { PatientLayout } from '@/components/layout/PatientLayout';
import { Card, CardContent } from '@/components/ui/card';
import { CardSkeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/api';

export interface ClinicDto {
  id: string;
  name: string;
  address: string;
  phone: string;
  timezone: string;
  slug: string;
}

export function ClinicList() {
  const { t } = useTranslation();
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['clinics'],
    queryFn: () => apiFetch<{ clinics: ClinicDto[] }>('/clinics'),
  });

  return (
    <PatientLayout>
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-bold text-ink-primary">{t('booking.selectClinic')}</h1>
          <p className="mt-1 text-sm text-ink-secondary">{t('booking.selectClinicSubtitle')}</p>
        </div>

        {isLoading && (
          <div className="space-y-3">
            <CardSkeleton />
            <CardSkeleton />
          </div>
        )}

        {isError && (
          <ErrorState
            message={error instanceof Error ? error.message : t('booking.loadClinicsError')}
            onRetry={() => void refetch()}
          />
        )}

        {!isLoading && !isError && data?.clinics.length === 0 && (
          <EmptyState
            title={t('booking.noClinics')}
            icon={<Building2 className="h-6 w-6" aria-hidden="true" />}
          />
        )}

        <div className="space-y-3">
          {data?.clinics.map((clinic) => (
            <Link key={clinic.id} to={`/book/${clinic.id}`} className="group block">
              <Card className="transition-all hover:border-brand hover:shadow-elevated">
                <CardContent className="flex items-center gap-4 p-5">
                  <div
                    aria-hidden="true"
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-brand-border bg-brand-soft text-brand"
                  >
                    <Building2 className="h-6 w-6" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <h2 className="text-lg font-bold text-ink-primary transition-colors group-hover:text-brand">
                      {clinic.name}
                    </h2>
                    <p className="flex items-start gap-1.5 text-sm text-ink-secondary">
                      <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                      <span>{clinic.address}</span>
                    </p>
                    <p className="flex items-center gap-1.5 text-xs font-medium text-ink-tertiary">
                      <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{clinic.phone}</span>
                    </p>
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
