import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PauseCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiFetch } from '@/lib/api';

export function PauseQueueDialog({
  open,
  onClose,
  doctorId,
}: {
  open: boolean;
  onClose: () => void;
  doctorId: string;
}) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const defaultDelayNote = t('dashboard.defaultDelayNote');
  const [delayMinutes, setDelayMinutes] = React.useState(15);
  const [delayMessage, setDelayMessage] = React.useState(() => defaultDelayNote);
  const [hasEditedNote, setHasEditedNote] = React.useState(false);
  const [notifyPatients, setNotifyPatients] = React.useState(true);

  React.useEffect(() => {
    if (!hasEditedNote) {
      setDelayMessage(defaultDelayNote);
    }
  }, [defaultDelayNote, hasEditedNote]);

  const mutation = useMutation({
    mutationFn: () =>
      apiFetch(`/queue/doctor/${doctorId}/pause`, {
        method: 'POST',
        body: { delayMinutes, delayMessage, notifyPatients },
      }),
    onSuccess: () => {
      showToast(t('dashboard.queuePausedToast'), 'info');
      void queryClient.invalidateQueries({ queryKey: ['doctor-queue', doctorId] });
      onClose();
    },
    onError: (err) => {
      showToast(err instanceof ApiError ? err.message : t('dashboard.pauseError'), 'error');
    },
  });

  return (
    <Dialog open={open} onClose={onClose} title={t('dashboard.pauseTitle')}>
      <div className="space-y-4">
        <div>
          <Label htmlFor="delay-mins">{t('dashboard.delayMinutes')}</Label>
          <Input
            id="delay-mins"
            type="number"
            min={5}
            max={180}
            className="mt-1.5"
            value={delayMinutes}
            onChange={(e) => setDelayMinutes(Number(e.target.value) || 15)}
          />
        </div>

        <div>
          <Label htmlFor="delay-msg">{t('dashboard.delayMessage')}</Label>
          <Input
            id="delay-msg"
            className="mt-1.5"
            value={delayMessage}
            onChange={(e) => {
              setHasEditedNote(true);
              setDelayMessage(e.target.value);
            }}
          />
        </div>

        <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium text-ink-primary">
          <input
            type="checkbox"
            checked={notifyPatients}
            onChange={(e) => setNotifyPatients(e.target.checked)}
            className="h-5 w-5 rounded border-border-strong accent-brand"
          />
          <span>{t('dashboard.notifyPatients')}</span>
        </label>

        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={onClose}>
            {t('app.cancel')}
          </Button>
          <Button variant="danger" loading={mutation.isPending} onClick={() => mutation.mutate()}>
            <PauseCircle className="h-4 w-4" aria-hidden="true" />
            <span>{t('dashboard.pauseQueue')}</span>
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
