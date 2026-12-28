import * as React from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { staffLoginSchema, type StaffLoginInput } from '@clinicq/shared';
import { Lock } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { ClinicQLogo } from '@/components/brand/ClinicQLogo';
import { LanguageToggle } from '@/components/common/LanguageToggle';
import { OfflineBanner } from '@/components/common/StatusFeedback';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiFetch, type AuthUserDto } from '@/lib/api';
import { homeRouteForRole, useAuth } from './useAuth';

export function StaffLogin() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { setAuthenticatedSession } = useAuth();
  const [serverError, setServerError] = React.useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<StaffLoginInput>({
    resolver: zodResolver(staffLoginSchema),
  });

  const onSubmit = async (values: StaffLoginInput) => {
    setServerError(null);
    try {
      const res = await apiFetch<{ accessToken: string; user: AuthUserDto }>('/auth/login', {
        method: 'POST',
        body: values,
        skipAuthRefresh: true,
      });
      setAuthenticatedSession(res.accessToken, res.user);
      showToast(t('auth.signedInToast', { name: res.user.name }), 'success');
      void navigate(homeRouteForRole(res.user.role));
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : t('auth.signInFailed'));
    }
  };

  return (
    <div className="bg-clinic-mesh flex min-h-screen flex-col">
      <OfflineBanner />
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-8">
        <div className="mb-5 flex justify-end">
          <LanguageToggle />
        </div>
        <div className="mb-6 text-center">
          <ClinicQLogo size="lg" className="justify-center" />
          <p className="mt-2 text-sm font-medium text-ink-secondary">{t('app.tagline')}</p>
        </div>

        <Card className="overflow-hidden border-t-4 border-t-brand shadow-elevated">
          <CardContent className="p-6 sm:p-7">
            <h1 className="text-xl font-bold text-ink-primary">{t('auth.staffTitle')}</h1>
            <p className="mt-1 text-sm text-ink-secondary">{t('auth.staffSubtitle')}</p>

            <form onSubmit={handleSubmit(onSubmit)} noValidate className="mt-5 space-y-4">
              <div>
                <Label htmlFor="staff-email">{t('auth.emailLabel')}</Label>
                <Input
                  id="staff-email"
                  type="email"
                  autoComplete="email"
                  placeholder={t('auth.emailPlaceholder')}
                  className="mt-1.5"
                  hasError={Boolean(errors.email)}
                  {...register('email')}
                />
                {errors.email && (
                  <p className="mt-1 text-sm text-[#B91C1C]">{t('auth.invalidEmail')}</p>
                )}
              </div>

              <div>
                <Label htmlFor="staff-password">{t('auth.passwordLabel')}</Label>
                <Input
                  id="staff-password"
                  type="password"
                  autoComplete="current-password"
                  className="mt-1.5"
                  hasError={Boolean(errors.password)}
                  {...register('password')}
                />
                {errors.password && (
                  <p className="mt-1 text-sm text-[#B91C1C]">{t('auth.invalidPassword')}</p>
                )}
              </div>

              {serverError && (
                <p role="alert" className="text-sm font-medium text-[#B91C1C]">
                  {serverError}
                </p>
              )}

              <Button type="submit" className="w-full" loading={isSubmitting}>
                <Lock className="h-4 w-4" aria-hidden="true" />
                <span>{t('auth.signIn')}</span>
              </Button>
            </form>

            <div className="mt-5 border-t border-border-subtle pt-4 text-center text-sm">
              <Link to="/login" className="font-semibold text-brand hover:underline">
                {t('auth.patientLoginLink')}
              </Link>
            </div>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
