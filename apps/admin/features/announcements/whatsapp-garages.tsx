'use client';

import type { AnnouncementDetail } from '@gearva/contracts';
import { buttonClass } from '@gearva/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ApiErrorAlert } from '@/components/api-error';
import { api, apiPost } from '@/lib/api';
import { useDates } from '@/lib/format';

/**
 * Step 7.28 (flow.md 11.9): the message on WhatsApp, one tap for each garage, from the
 * admin's own WhatsApp. A tap opens the chat with the text ready and marks the garage, so
 * nobody is written to twice by accident.
 */
export function WhatsappGarages({ announcementId }: { announcementId: string }) {
  const t = useTranslations('announcements');
  const { dateTime } = useDates();
  const queryClient = useQueryClient();
  const key = ['announcement', announcementId];
  const url = `/admin/v1/announcements/${announcementId}`;
  const message = useQuery({ queryKey: key, queryFn: () => api<AnnouncementDetail>(url) });
  const opened = useMutation({
    mutationFn: (garageId: string) =>
      apiPost<AnnouncementDetail>(`${url}/garages/${garageId}/whatsapp`),
    onSuccess: (updated) => {
      queryClient.setQueryData(key, updated);
      void queryClient.invalidateQueries({ queryKey: ['announcements'] });
    },
  });
  return (
    <div className="space-y-2 rounded-xl border border-line p-3">
      <p className="text-xs text-muted">{t('whatsappHint')}</p>
      <ApiErrorAlert error={message.error ?? opened.error} />
      {message.isPending && <p className="text-sm text-muted">{t('loading')}</p>}
      <ul className="max-h-96 divide-y divide-line overflow-auto text-sm">
        {message.data?.garageList.map((g) => (
          <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div>
              <p className="font-medium">{g.name}</p>
              <p className="text-xs text-muted">
                {g.ownerName && `${g.ownerName} · `}
                <span dir="ltr">+{g.whatsapp.phone}</span>
              </p>
              {g.whatsappAt && (
                <p className="text-xs text-muted">
                  ✓ {t('whatsappOpened', { date: dateTime(g.whatsappAt) })}
                </p>
              )}
            </div>
            <a
              href={`https://wa.me/${g.whatsapp.phone}?text=${encodeURIComponent(g.whatsapp.text)}`}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonClass(g.whatsappAt ? 'secondary' : 'primary')}
              onClick={() => opened.mutate(g.id)}
            >
              {g.whatsappAt ? t('whatsappAgain') : t('whatsapp')}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
