import * as React from 'react';
import { AlertTriangle, CalendarX2, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/cn';

export function EmptyState({
  title,
  description,
  action,
  icon,
  dark = false,
  className,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  dark?: boolean;
  className?: string;
}) {
  return (
    <Card
      className={cn('border-dashed', dark && 'border-slate-700 bg-slate-900 text-white', className)}
    >
      <CardContent className="flex flex-col items-center justify-center py-10 text-center">
        <div
          className={cn(
            'mb-3 flex h-12 w-12 items-center justify-center rounded-full',
            dark ? 'bg-slate-800 text-teal-300' : 'bg-muted text-ink-secondary',
          )}
        >
          {icon ?? <CalendarX2 className="h-6 w-6" aria-hidden="true" />}
        </div>
        <h3 className={cn('text-base font-semibold', dark ? 'text-white' : 'text-ink-primary')}>
          {title}
        </h3>
        {description && (
          <p
            className={cn('mt-1 max-w-sm text-sm', dark ? 'text-slate-300' : 'text-ink-secondary')}
          >
            {description}
          </p>
        )}
        {action && <div className="mt-4">{action}</div>}
      </CardContent>
    </Card>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <Card className="border-red-200 bg-red-50/70">
      <CardContent className="flex flex-col items-center justify-center py-8 text-center">
        <AlertTriangle className="mb-2 h-8 w-8 text-red-700" aria-hidden="true" />
        <p className="text-base font-semibold text-red-900">{message}</p>
        {onRetry && (
          <Button variant="outline" className="mt-4 border-red-300 bg-white" onClick={onRetry}>
            {t('app.retry')}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

export function OfflineBanner() {
  const { t } = useTranslation();
  const [offline, setOffline] = React.useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );

  React.useEffect(() => {
    const onOffline = () => setOffline(true);
    const onOnline = () => setOffline(false);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  if (!offline) return null;

  return (
    <div
      role="alert"
      className="flex items-center justify-center gap-2 bg-amber-100 px-4 py-2 text-sm font-medium text-amber-950"
    >
      <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{t('app.offlineBanner')}</span>
    </div>
  );
}

function ErrorBoundaryFallback() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
      <Card className="max-w-md">
        <CardContent className="py-8 text-center">
          <AlertTriangle className="mx-auto mb-3 h-10 w-10 text-red-700" aria-hidden="true" />
          <h1 className="text-xl font-bold text-ink-primary">{t('app.errorBoundaryTitle')}</h1>
          <p className="mt-2 text-sm text-ink-secondary">{t('app.errorBoundaryBody')}</p>
          <Button className="mt-5" onClick={() => window.location.reload()}>
            {t('app.reload')}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  public override state = { hasError: false };

  public static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  public override render() {
    if (this.state.hasError) {
      return <ErrorBoundaryFallback />;
    }
    return this.props.children;
  }
}

export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
      <Card className="max-w-md text-center">
        <CardContent className="py-10">
          <p className="text-4xl font-extrabold text-brand">404</p>
          <h1 className="mt-2 text-xl font-bold text-ink-primary">{t('app.notFoundTitle')}</h1>
          <p className="mt-2 text-sm text-ink-secondary">{t('app.notFoundBody')}</p>
          <Link
            to="/"
            className="mt-6 inline-flex min-h-12 items-center justify-center rounded-input bg-brand px-5 font-semibold text-white hover:bg-brand-hover"
          >
            {t('app.goHome')}
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
