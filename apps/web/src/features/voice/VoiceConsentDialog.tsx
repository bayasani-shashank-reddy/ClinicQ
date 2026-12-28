import { Mic, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';

export const VOICE_CONSENT_STORAGE_KEY = 'clinicq_voice_consent_v1';

export function readVoiceConsent(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(VOICE_CONSENT_STORAGE_KEY) === 'granted';
  } catch {
    return false;
  }
}

export function writeVoiceConsent(granted: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (granted) {
      window.localStorage.setItem(VOICE_CONSENT_STORAGE_KEY, 'granted');
    } else {
      window.localStorage.removeItem(VOICE_CONSENT_STORAGE_KEY);
    }
  } catch {
    // Ignore restricted storage errors
  }
}

export function VoiceConsentDialog({
  open,
  onAccept,
  onDecline,
}: {
  open: boolean;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const { t } = useTranslation();

  return (
    <Dialog
      open={open}
      onClose={onDecline}
      title={t('voice.consentTitle')}
      description={t('voice.consentSubtitle')}
    >
      <div className="space-y-4">
        <div className="space-y-2 rounded-card border border-brand-border bg-brand-soft/40 p-3.5 text-sm text-ink-primary">
          <p className="flex items-start gap-2 font-semibold text-brand">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t('voice.consentPrivacyTitle')}</span>
          </p>
          <ul className="list-disc space-y-1 pl-6 text-xs text-ink-secondary">
            <li>{t('voice.consentCloudNotice')}</li>
            <li>{t('voice.consentNoAudio')}</li>
            <li>{t('voice.consentNoTranscriptLog')}</li>
            <li>{t('voice.consentNoSecrets')}</li>
            <li>{t('voice.consentTypedFallback')}</li>
          </ul>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={onDecline}>
            {t('voice.consentDecline')}
          </Button>
          <Button type="button" onClick={onAccept}>
            <Mic className="h-4 w-4" aria-hidden="true" />
            <span>{t('voice.consentAccept')}</span>
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
