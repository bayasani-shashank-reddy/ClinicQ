import * as React from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/cn';

export type ToastVariant = 'success' | 'error' | 'info';

interface ToastItem {
  id: string;
  title: string;
  variant: ToastVariant;
}

interface ToastContextValue {
  showToast: (title: string, variant?: ToastVariant) => void;
}

const ToastContext = React.createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const [toasts, setToasts] = React.useState<ToastItem[]>([]);

  const dismiss = React.useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = React.useCallback(
    (title: string, variant: ToastVariant = 'info') => {
      const id = crypto.randomUUID();
      setToasts((prev) => [...prev.slice(-1), { id, title, variant }]);
      window.setTimeout(() => dismiss(id), 2500);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div
        className="pointer-events-none fixed bottom-20 left-4 right-4 z-50 flex flex-col items-center gap-2 sm:bottom-24 sm:left-auto sm:right-6 sm:items-end"
        aria-live="polite"
      >
        {toasts.map((item) => (
          <div
            key={item.id}
            role="status"
            className={cn(
              'pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded-card border px-4 py-3 text-sm font-medium shadow-elevated backdrop-blur-md transition-all',
              item.variant === 'success' && 'border-green-200 bg-green-50/95 text-green-900',
              item.variant === 'error' && 'border-red-200 bg-red-50/95 text-red-900',
              item.variant === 'info' && 'border-border-subtle bg-surface/95 text-ink-primary',
            )}
          >
            {item.variant === 'success' && (
              <CheckCircle2 className="h-5 w-5 shrink-0 text-green-700" aria-hidden="true" />
            )}
            {item.variant === 'error' && (
              <AlertCircle className="h-5 w-5 shrink-0 text-red-700" aria-hidden="true" />
            )}
            {item.variant === 'info' && (
              <Info className="h-5 w-5 shrink-0 text-brand" aria-hidden="true" />
            )}
            <span className="flex-1">{item.title}</span>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              aria-label={t('app.dismissNotification')}
              className="rounded p-1 hover:bg-black/5"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = React.useContext(ToastContext);
  if (!ctx) {
    return { showToast: () => undefined };
  }
  return ctx;
}
