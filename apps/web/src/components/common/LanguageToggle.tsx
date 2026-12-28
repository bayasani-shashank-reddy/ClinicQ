import { Globe } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/cn';

const LANGUAGES = [
  { code: 'en', label: 'EN', nativeName: 'English' },
  { code: 'te', label: 'తె', nativeName: 'తెలుగు' },
  { code: 'hi', label: 'हि', nativeName: 'हिन्दी' },
] as const;

export function LanguageToggle({ className }: { className?: string }) {
  const { t, i18n } = useTranslation();
  const activeCode = (i18n.resolvedLanguage ?? i18n.language ?? 'en').split('-')[0];

  return (
    <div
      role="group"
      aria-label={t('nav.switchLanguage')}
      className={cn(
        'inline-flex items-center gap-0.5 rounded-input border border-border-subtle bg-surface p-0.5',
        className,
      )}
    >
      <Globe className="ml-1.5 mr-0.5 h-3.5 w-3.5 shrink-0 text-ink-secondary" aria-hidden="true" />
      {LANGUAGES.map((lang) => {
        const active = activeCode === lang.code;
        return (
          <button
            key={lang.code}
            type="button"
            onClick={() => void i18n.changeLanguage(lang.code)}
            aria-pressed={active}
            aria-label={lang.nativeName}
            title={lang.nativeName}
            className={cn(
              'inline-flex min-h-8 min-w-8 items-center justify-center rounded-[8px] px-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
              active
                ? 'bg-brand text-white'
                : 'text-ink-secondary hover:bg-muted hover:text-ink-primary',
            )}
          >
            {lang.label}
          </button>
        );
      })}
    </div>
  );
}
