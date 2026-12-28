import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/cn';

interface ClinicQLogoProps {
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  showTagline?: boolean;
}

export function ClinicQLogo({ className, size = 'md', showTagline = false }: ClinicQLogoProps) {
  const { t } = useTranslation();
  const iconSize = size === 'sm' ? 'h-8 w-8' : size === 'lg' ? 'h-12 w-12' : 'h-9 w-9';
  const textSize = size === 'sm' ? 'text-lg' : size === 'lg' ? 'text-2xl' : 'text-xl';

  return (
    <div className={cn('inline-flex items-center gap-2.5', className)}>
      <svg className={cn(iconSize, 'shrink-0')} viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <rect width="64" height="64" rx="16" fill="var(--brand-primary)" />
        <circle cx="30" cy="30" r="14" stroke="#FFFFFF" strokeWidth="5" />
        <path d="M39 39L48 48" stroke="#CCFBF1" strokeWidth="5.5" strokeLinecap="round" />
        <path
          d="M23 30H27L29.5 25L32.5 35L35 30H37"
          stroke="#FFFFFF"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <div className="leading-tight">
        <span className={cn(textSize, 'font-bold tracking-tight text-ink-primary')}>
          Clinic<span className="text-brand">Q</span>
        </span>
        {showTagline && (
          <p className="text-xs font-medium text-ink-secondary">{t('app.tagline')}</p>
        )}
      </div>
    </div>
  );
}
