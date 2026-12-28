import type * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  BarChart3,
  Building2,
  CalendarCog,
  CalendarOff,
  ClipboardList,
  LogOut,
  Monitor,
  Stethoscope,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { NavLink, useNavigate } from 'react-router-dom';
import { ClinicQLogo } from '@/components/brand/ClinicQLogo';
import { LanguageToggle } from '@/components/common/LanguageToggle';
import { OfflineBanner } from '@/components/common/StatusFeedback';
import { useAuth } from '@/features/auth/useAuth';
import { apiFetch } from '@/lib/api';
import { cn } from '@/lib/cn';

const FALLBACK_BOARD_SLUG = 'deccan-care-banjara-hills';

export function StaffLayout({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const clinicsQuery = useQuery({
    queryKey: ['clinics'],
    queryFn: () => apiFetch<{ clinics: Array<{ id: string; slug: string }> }>('/clinics'),
    enabled: Boolean(user?.clinicId),
    staleTime: 5 * 60_000,
  });

  const clinicSlug =
    clinicsQuery.data?.clinics.find((c) => c.id === user?.clinicId)?.slug ?? FALLBACK_BOARD_SLUG;

  const isSystemAdmin = user?.role === 'system_admin';
  const isAdmin = user?.role === 'admin';
  const canViewLeaves = user?.role === 'admin' || user?.role === 'doctor';
  const canViewAnalytics = user?.role === 'admin' || user?.role === 'doctor';

  const navItems = [
    { to: '/system-admin', label: 'Platform Admin', Icon: Building2, show: isSystemAdmin },
    { to: '/staff/queue', label: t('nav.queueBoard'), Icon: ClipboardList, show: !isSystemAdmin },
    { to: '/staff/analytics', label: t('nav.analytics'), Icon: BarChart3, show: canViewAnalytics },
    { to: '/admin/doctors', label: t('nav.doctors'), Icon: Stethoscope, show: isAdmin },
    { to: '/admin/schedules', label: t('nav.schedules'), Icon: CalendarCog, show: isAdmin },
    { to: '/admin/leaves', label: t('nav.leaves'), Icon: CalendarOff, show: canViewLeaves },
    { to: '/admin/clinic', label: t('nav.clinicSettings'), Icon: Building2, show: isAdmin },
    {
      to: '/admin/system-health',
      label: t('nav.systemHealth'),
      Icon: Activity,
      show: isAdmin || isSystemAdmin,
    },
    {
      to: `/board/${clinicSlug}`,
      label: t('nav.waitingRoom'),
      Icon: Monitor,
      show: !isSystemAdmin,
    },
  ].filter((item) => item.show);

  const staffInitials = (user?.name ?? 'S')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

  return (
    <div className="flex min-h-screen flex-col bg-canvas lg:flex-row">
      <aside className="border-b border-border-subtle bg-surface shadow-sm lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-b-0 lg:border-r lg:shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4 lg:border-b lg:border-border-subtle">
          <ClinicQLogo size="sm" showTagline />
          <div className="flex items-center gap-1.5">
            <LanguageToggle />
            <button
              type="button"
              onClick={() => void logout().then(() => navigate('/staff/login'))}
              aria-label={t('app.signOut')}
              className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-input text-ink-secondary hover:bg-muted lg:hidden"
            >
              <LogOut className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>

        <nav
          aria-label={t('nav.staffSidebar')}
          className="flex gap-1.5 overflow-x-auto px-3 py-2.5 lg:flex-1 lg:flex-col lg:p-3"
        >
          {navItems.map(({ to, label, Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn(
                  'flex min-h-12 shrink-0 items-center gap-3 rounded-input px-3.5 py-2.5 text-sm font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
                  isActive
                    ? 'border border-brand-border/80 bg-brand-soft/80 text-brand shadow-xs'
                    : 'border border-transparent text-ink-secondary hover:bg-muted hover:text-ink-primary',
                )
              }
            >
              <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        {user && (
          <div className="hidden border-t border-border-subtle bg-slate-50/70 p-4 lg:block">
            <div className="flex items-center gap-3">
              <div
                aria-hidden="true"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand font-bold text-white"
              >
                {staffInitials}
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-ink-primary">{user.name}</p>
                <p className="text-xs font-medium text-ink-secondary">
                  {t(`roles.${user.role}`, { defaultValue: user.role })}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void logout().then(() => navigate('/staff/login'))}
              className="mt-3 flex min-h-10 w-full items-center gap-2 rounded-input border border-border-subtle bg-surface px-3 text-sm font-semibold text-ink-secondary transition-colors hover:border-border-strong hover:text-ink-primary"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>{t('app.signOut')}</span>
            </button>
          </div>
        )}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <OfflineBanner />
        <main className="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
