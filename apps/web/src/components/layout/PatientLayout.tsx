import * as React from 'react';
import { Bell, CalendarDays, Clock, LogOut, PlusCircle, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { ClinicQLogo } from '@/components/brand/ClinicQLogo';
import { LanguageToggle } from '@/components/common/LanguageToggle';
import { OfflineBanner } from '@/components/common/StatusFeedback';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import { useAuth } from '@/features/auth/useAuth';
import { VoiceAssistantPanel } from '@/features/voice/VoiceAssistantPanel';
import { cn } from '@/lib/cn';

export function PatientLayout({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const { user, logout, deleteMyData } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [deleteDialogOpen, setDeleteDialogOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);

  const handleDeleteData = async () => {
    setDeleting(true);
    try {
      await deleteMyData();
      setDeleteDialogOpen(false);
      showToast(t('auth.deleteDataSuccess'), 'success');
      void navigate('/login');
    } catch {
      showToast(t('auth.deleteDataError'), 'error');
    } finally {
      setDeleting(false);
    }
  };

  const navItems = [
    { to: '/book', label: t('nav.book'), Icon: PlusCircle },
    { to: '/appointments', label: t('nav.appointments'), Icon: CalendarDays },
    { to: '/live', label: t('nav.liveToken'), Icon: Clock },
  ];

  return (
    <div className="flex min-h-screen flex-col bg-canvas">
      <OfflineBanner />
      <header className="sticky top-0 z-30 border-b border-border-subtle bg-surface/90 shadow-sm backdrop-blur-md">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-2 px-4 py-3">
          <NavLink to="/book" aria-label={t('nav.homeAria')}>
            <ClinicQLogo size="sm" />
          </NavLink>
          <div className="flex items-center gap-1.5">
            <LanguageToggle />
            {user && (
              <>
                <Link
                  to="/notifications"
                  aria-label={t('notifications.title')}
                  title={t('notifications.title')}
                  className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-input text-ink-secondary transition-colors hover:bg-muted hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <Bell className="h-4 w-4" aria-hidden="true" />
                </Link>
                <button
                  type="button"
                  onClick={() => setDeleteDialogOpen(true)}
                  aria-label={t('auth.deleteDataButton')}
                  title={t('auth.deleteDataButton')}
                  className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-input text-ink-secondary transition-colors hover:bg-red-50 hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => void logout().then(() => navigate('/login'))}
                  aria-label={t('app.signOut')}
                  className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-input text-ink-secondary transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-28 pt-5">{children}</main>

      <VoiceAssistantPanel />

      <nav
        aria-label={t('nav.patientNavigation')}
        className="fixed bottom-0 left-0 right-0 z-30 border-t border-border-subtle bg-surface/95 shadow-[0_-4px_16px_rgba(15,23,42,0.04)] backdrop-blur-md"
      >
        <div className="mx-auto grid max-w-2xl grid-cols-3">
          {navItems.map(({ to, label, Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn(
                  'flex min-h-16 flex-col items-center justify-center gap-1 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand',
                  isActive ? 'text-brand' : 'text-ink-secondary hover:text-ink-primary',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    className={cn(
                      'flex h-7 w-12 items-center justify-center rounded-full transition-colors',
                      isActive ? 'bg-brand-soft text-brand' : 'bg-transparent',
                    )}
                  >
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span>{label}</span>
                </>
              )}
            </NavLink>
          ))}
        </div>
      </nav>

      <Dialog
        open={deleteDialogOpen}
        onClose={() => setDeleteDialogOpen(false)}
        title={t('auth.deleteDataButton')}
        description={t('auth.deleteDataConfirm')}
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>
            {t('app.cancel')}
          </Button>
          <Button variant="danger" loading={deleting} onClick={handleDeleteData}>
            {t('auth.deleteDataButton')}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
