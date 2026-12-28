import * as React from 'react';
import { otpRequestSchema, otpVerifySchema } from '@clinicq/shared';
import { ShieldCheck, Smartphone } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ClinicQLogo } from '@/components/brand/ClinicQLogo';
import { LanguageToggle } from '@/components/common/LanguageToggle';
import { OfflineBanner } from '@/components/common/StatusFeedback';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiFetch, type AuthUserDto } from '@/lib/api';
import { useAuth } from './useAuth';

export function OtpLogin() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTarget = searchParams.get('redirect');
  const safeRedirect =
    redirectTarget && redirectTarget.startsWith('/') && !redirectTarget.startsWith('//')
      ? redirectTarget
      : '/book';
  const { showToast } = useToast();
  const { setAuthenticatedSession } = useAuth();

  const [step, setStep] = React.useState<'phone' | 'otp'>('phone');
  const [phone, setPhone] = React.useState('');
  const [normalizedPhone, setNormalizedPhone] = React.useState('');
  const [otp, setOtp] = React.useState('');
  const [needsOnboarding, setNeedsOnboarding] = React.useState(false);
  const [name, setName] = React.useState('');
  const [consentAccepted, setConsentAccepted] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [resendSeconds, setResendSeconds] = React.useState(0);
  const [demoMode, setDemoMode] = React.useState(false);

  React.useEffect(() => {
    apiFetch<{ demoMode: boolean }>('/auth/demo-config', { skipAuthRefresh: true })
      .then((res) => setDemoMode(Boolean(res.demoMode)))
      .catch(() => setDemoMode(false));
  }, []);

  React.useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = window.setTimeout(() => setResendSeconds((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [resendSeconds]);

  const sendOtpRequest = async (targetPhone: string) => {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiFetch('/auth/otp/request', {
        method: 'POST',
        body: { phone: targetPhone },
        skipAuthRefresh: true,
      });
      setNormalizedPhone(targetPhone);
      setStep('otp');
      setResendSeconds(30);
      showToast(t('auth.otpSentToast'), 'info');
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : t('auth.otpSendFailed'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const parsed = otpRequestSchema.safeParse({ phone });
    if (!parsed.success) {
      setErrorMsg(t('auth.invalidPhone'));
      return;
    }

    await sendOtpRequest(parsed.data.phone);
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (needsOnboarding && (!name.trim() || !consentAccepted)) {
      setErrorMsg(t('auth.consentRequired'));
      return;
    }

    const parsed = otpVerifySchema.safeParse({
      phone: normalizedPhone,
      otp,
      ...(needsOnboarding ? { name: name.trim(), consentAccepted } : {}),
    });

    if (!parsed.success) {
      const firstField = parsed.error.issues[0]?.path[0];
      setErrorMsg(firstField === 'name' ? t('auth.invalidName') : t('auth.invalidOtp'));
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{ accessToken: string; user: AuthUserDto }>('/auth/otp/verify', {
        method: 'POST',
        body: parsed.data,
        skipAuthRefresh: true,
      });
      setAuthenticatedSession(res.accessToken, res.user);
      showToast(t('auth.welcomeToast', { name: res.user.name }), 'success');
      void navigate(safeRedirect);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ONBOARDING_REQUIRED') {
        setNeedsOnboarding(true);
        setErrorMsg(null);
      } else {
        setErrorMsg(err instanceof ApiError ? err.message : t('auth.otpVerifyFailed'));
      }
    } finally {
      setSubmitting(false);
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
            <h1 className="text-xl font-bold text-ink-primary">{t('auth.patientTitle')}</h1>
            <p className="mt-1 text-sm text-ink-secondary">{t('auth.patientSubtitle')}</p>

            {demoMode && (
              <div
                role="note"
                className="mt-3 rounded-input border border-brand-border bg-brand-soft/40 px-3 py-2 text-xs font-medium text-brand"
              >
                Demo mode is active: enter your 6-digit demo patient access code on the next step
                (no real SMS is sent).
              </div>
            )}

            {step === 'phone' ? (
              <form onSubmit={handleRequestOtp} className="mt-5 space-y-4">
                <div>
                  <Label htmlFor="patient-phone">{t('auth.phoneLabel')}</Label>
                  <div className="relative mt-1.5">
                    <Input
                      id="patient-phone"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      placeholder={t('auth.phonePlaceholder')}
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      hasError={Boolean(errorMsg)}
                    />
                  </div>
                </div>

                {errorMsg && (
                  <p role="alert" className="text-sm font-medium text-[#B91C1C]">
                    {errorMsg}
                  </p>
                )}

                <Button type="submit" className="w-full" loading={submitting}>
                  <Smartphone className="h-4 w-4" aria-hidden="true" />
                  <span>{t('auth.sendOtp')}</span>
                </Button>
              </form>
            ) : (
              <form onSubmit={handleVerifyOtp} className="mt-5 space-y-4">
                <div className="flex items-center justify-between rounded-input bg-muted px-3 py-2 text-sm">
                  <span className="font-semibold text-ink-primary">{normalizedPhone}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setStep('phone');
                      setOtp('');
                      setNeedsOnboarding(false);
                      setErrorMsg(null);
                    }}
                    className="font-semibold text-brand hover:underline"
                  >
                    {t('auth.changePhone')}
                  </button>
                </div>

                <div>
                  <Label htmlFor="patient-otp">{t('auth.otpLabel')}</Label>
                  <Input
                    id="patient-otp"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    autoComplete="one-time-code"
                    placeholder={t('auth.otpPlaceholder')}
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    className="mt-1.5 text-center text-xl font-bold tracking-[0.35em] tabular-nums"
                    hasError={Boolean(errorMsg)}
                  />
                </div>

                {needsOnboarding && (
                  <div className="space-y-3 rounded-card border border-brand-border bg-brand-soft/40 p-4">
                    <p className="flex items-center gap-1.5 text-sm font-semibold text-brand">
                      <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{t('auth.firstTimeSetup')}</span>
                    </p>
                    <div>
                      <Label htmlFor="patient-name">{t('auth.nameLabel')}</Label>
                      <Input
                        id="patient-name"
                        type="text"
                        autoComplete="name"
                        placeholder={t('auth.namePlaceholder')}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className="mt-1.5 bg-surface"
                      />
                    </div>
                    <label className="flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed text-ink-primary">
                      <input
                        type="checkbox"
                        checked={consentAccepted}
                        onChange={(e) => setConsentAccepted(e.target.checked)}
                        className="mt-0.5 h-5 w-5 shrink-0 rounded border-border-strong accent-brand"
                      />
                      <span>{t('auth.dpdpConsent')}</span>
                    </label>
                  </div>
                )}

                {errorMsg && (
                  <p role="alert" className="text-sm font-medium text-[#B91C1C]">
                    {errorMsg}
                  </p>
                )}

                <Button type="submit" className="w-full" loading={submitting}>
                  {t('auth.verifyOtp')}
                </Button>

                <div className="flex justify-center">
                  <button
                    type="button"
                    disabled={resendSeconds > 0 || submitting}
                    onClick={() => void sendOtpRequest(normalizedPhone)}
                    className="text-xs font-semibold text-brand disabled:text-ink-tertiary hover:underline"
                  >
                    {resendSeconds > 0
                      ? t('auth.resendIn', { seconds: resendSeconds })
                      : t('auth.resendOtp')}
                  </button>
                </div>
              </form>
            )}

            <div className="mt-6 flex flex-col gap-2 border-t border-border-subtle pt-4 text-center text-sm">
              <Link to="/book" className="font-semibold text-brand hover:underline">
                {t('auth.browseClinicsFirst')}
              </Link>
              <Link
                to="/staff/login"
                className="font-medium text-ink-secondary hover:text-ink-primary"
              >
                {t('auth.staffLoginLink')}
              </Link>
            </div>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
