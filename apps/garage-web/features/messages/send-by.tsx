'use client';

import type { MessageChannel, MessageTo } from '@gearva/contracts';
import { Alert, Button, buttonClass } from '@gearva/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';

const WAYS = ['WHATSAPP', 'APP', 'EMAIL'] as const;
type Way = (typeof WAYS)[number];

/**
 * Step 7.26 (flow.md 9.7, 9.8): where a message goes, chosen by staff: WhatsApp (their own,
 * opened with the text), the owner app, email, or several at once. The one tap does it all:
 * a browser opens WhatsApp only in the moment of the tap. What was sent is ticked off, so
 * pressing again sends only what is new or failed.
 */
export function SendBy({
  to,
  text,
  onWhatsapp,
  onSend,
  onCancel,
}: {
  to: MessageTo;
  text: string;
  /** WhatsApp was opened: log it */
  onWhatsapp: () => Promise<unknown>;
  onSend: (sendBy: MessageChannel[]) => Promise<unknown>;
  onCancel: () => void;
}) {
  const t = useTranslations('sendBy');
  const tCommon = useTranslations('common');
  const queryClient = useQueryClient();
  const can: Record<Way, boolean> = {
    WHATSAPP: to.phone !== null,
    APP: to.app,
    EMAIL: to.email !== null,
  };
  const [picked, setPicked] = useState<Way[]>(() => WAYS.filter((w) => can[w]).slice(0, 1));
  const [done, setDone] = useState<Way[]>([]);
  const now = picked.filter((w) => !done.includes(w));

  const send = useMutation({
    mutationFn: async (ways: Way[]) => {
      if (ways.includes('WHATSAPP')) {
        await onWhatsapp();
        setDone((d) => [...d, 'WHATSAPP']);
      }
      const ours = ways.filter((w): w is MessageChannel => w !== 'WHATSAPP');
      if (ours.length > 0) {
        await onSend(ours);
        setDone((d) => [...d, ...ours]);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      void queryClient.invalidateQueries({ queryKey: ['reminders-attention'] });
    },
  });

  const blocked = now.length === 0 || text.trim() === '' || send.isPending;
  const label = now.length > 0 ? t('send') : t('sent');

  return (
    <div className="space-y-3">
      <fieldset>
        <legend className="mb-2 text-sm font-semibold">{t('title')}</legend>
        <div className="flex flex-wrap gap-2">
          {WAYS.map((way) => {
            const on = picked.includes(way);
            const sent = done.includes(way);
            return (
              <label
                key={way}
                className={`inline-flex min-h-11 items-center gap-2 rounded-[10px] border px-3 text-sm font-semibold ${
                  on ? 'border-brand bg-tint text-brand-ink' : 'border-line bg-card'
                } ${can[way] && !sent ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
              >
                <input
                  type="checkbox"
                  className="size-4"
                  checked={on}
                  disabled={!can[way] || sent || send.isPending}
                  onChange={(e) =>
                    setPicked((p) => (e.target.checked ? [...p, way] : p.filter((w) => w !== way)))
                  }
                />
                {t(`ways.${way}`)}
                {sent && <span aria-label={t('sent')}>✓</span>}
              </label>
            );
          })}
        </div>
        <ul className="mt-2 space-y-0.5 text-xs text-muted">
          {WAYS.filter((w) => !can[w]).map((w) => (
            <li key={w}>{t(`missing.${w}`)}</li>
          ))}
          {picked.includes('APP') && !done.includes('APP') && <li>{t('appHint')}</li>}
        </ul>
      </fieldset>

      {done.length > 0 && !send.isPending && (
        <Alert tone="success">{done.map((w) => t(`done.${w}`)).join(' ')}</Alert>
      )}
      <ApiErrorAlert error={send.error} />

      <div className="flex flex-wrap gap-2">
        {now.includes('WHATSAPP') ? (
          <a
            href={`https://wa.me/${to.phone}?text=${encodeURIComponent(text.trim())}`}
            target="_blank"
            rel="noopener noreferrer"
            aria-disabled={blocked}
            className={`${buttonClass()} ${blocked ? 'pointer-events-none opacity-50' : ''}`}
            onClick={() => send.mutate(now)}
          >
            {label}
          </a>
        ) : (
          <Button type="button" disabled={blocked} onClick={() => send.mutate(now)}>
            {label}
          </Button>
        )}
        <Button type="button" variant="secondary" onClick={onCancel}>
          {done.length > 0 ? tCommon('close') : tCommon('cancel')}
        </Button>
      </div>
    </div>
  );
}
