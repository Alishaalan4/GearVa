'use client';

import type {
  MarkWhatsappSentResponse,
  Paginated,
  ReminderAttentionItem,
  WhatsappSentResponse,
} from '@gearva/contracts';
import { Alert, Button, Pill, Textarea, buttonClass } from '@gearva/ui';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { Pager } from '@/components/pager';
import { CarStatusPill } from '@/features/vehicles/car-status-pill';
import { Link } from '@/i18n/navigation';
import { api, apiPost } from '@/lib/api';
import { calendarDate, useDistance } from '@/lib/format';

const PAGE_SIZE = 20;

/**
 * Step 7.14 (flow.md 9.7): every customer whose car is due soon or overdue, overdue
 * first. "Write a message" opens the reminder's ready WhatsApp text; opening WhatsApp
 * counts the round when it was waiting for WhatsApp ("To send", flow.md 9.5), otherwise
 * it is only logged.
 */
export function RemindersAttention() {
  const t = useTranslations('reminders');
  const tCommon = useTranslations('common');
  const [page, setPage] = useState(1);

  const list = useQuery({
    queryKey: ['reminders-attention', page],
    queryFn: () =>
      api<Paginated<ReminderAttentionItem>>(
        `/v1/reminders/attention?page=${page}&pageSize=${PAGE_SIZE}`,
      ),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3 sm:px-5">
        <Pill tone="ok">{t('automatic')}</Pill>
        <p className="text-sm text-soft-ink">{t('automaticText')}</p>
      </div>

      <div className="space-y-3 rounded-2xl border border-line bg-card p-4 sm:p-5">
        <ApiErrorAlert error={list.error} />
        {list.isPending && <p className="text-sm text-muted">{tCommon('loading')}</p>}
        {list.data?.items.length === 0 && (
          <p className="px-1 py-2 text-sm text-muted">{t('empty')}</p>
        )}
        <ul className="space-y-2.5">
          {list.data?.items.map((item) => (
            <li key={item.reminderId}>
              <AttentionRow item={item} />
            </li>
          ))}
        </ul>
        {list.data && (
          <Pager page={page} total={list.data.total} pageSize={PAGE_SIZE} onPage={setPage} />
        )}
      </div>
    </div>
  );
}

function AttentionRow({ item }: { item: ReminderAttentionItem }) {
  const t = useTranslations('reminders');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const format = useFormatter();
  const distance = useDistance();
  const queryClient = useQueryClient();
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState(item.whatsapp?.text ?? '');

  // A round waiting for WhatsApp is counted, as "Mark as sent" (9.5); otherwise the
  // message is logged as a service reminder from the customer (9.7).
  const sent = useMutation({
    mutationFn: (): Promise<MarkWhatsappSentResponse | WhatsappSentResponse> =>
      item.round !== null
        ? apiPost<MarkWhatsappSentResponse>(`/v1/reminders/${item.reminderId}/whatsapp-sent`, {
            round: item.round,
          })
        : apiPost<WhatsappSentResponse>(`/v1/customers/${item.customer.id}/whatsapp-sent`, {
            template: 'SERVICE_DUE',
          }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['reminders-attention'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  const service = item.serviceName[locale === 'ar' ? 'ar' : 'en'];
  const km = item.dueKm === null ? null : distance(item.dueKm, item.vehicle.distanceUnit);
  const date =
    item.dueDate === null
      ? null
      : format.dateTime(calendarDate(item.dueDate), { dateStyle: 'medium' });
  const next = [km, date].filter(Boolean).join(' · ');
  const url = `https://wa.me/${item.whatsapp?.phone ?? ''}?text=${encodeURIComponent(text.trim())}`;

  return (
    <div className="rounded-xl border border-line px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <Link href={`/customers/${item.customer.id}`} className="font-bold hover:underline">
            {item.customer.name}
          </Link>
          <p className="text-sm text-soft-ink">
            <Link href={`/vehicles/${item.vehicle.id}`} className="hover:underline">
              {item.vehicle.make} {item.vehicle.model} · <span dir="ltr">{item.vehicle.plate}</span>
            </Link>{' '}
            · {item.kind === 'RECOMMENDED_NEXT' ? t('recommended', { service }) : service}
            {next && ` · ${t('next', { value: next })}`}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {item.emailFailed && <Pill tone="bad">{t('emailFailed')}</Pill>}
          {item.round !== null && (
            <Pill tone="soft">
              {item.round > 1 ? t('followUp', { number: item.round - 1 }) : t('toSend')}
            </Pill>
          )}
          <CarStatusPill status={item.status} />
          {/* no phone: the email is the only way (step 7.23) */}
          {item.whatsapp && !writing && (
            <Button type="button" onClick={() => setWriting(true)}>
              {t('write')}
            </Button>
          )}
        </div>
      </div>

      {writing && (
        <div className="mt-3 space-y-3 border-t border-line pt-3">
          <Textarea
            rows={3}
            value={text}
            aria-label={t('message')}
            onChange={(e) => setText(e.target.value)}
          />
          {sent.isSuccess && <Alert tone="success">{t('opened')}</Alert>}
          <ApiErrorAlert error={sent.error} />
          <div className="flex flex-wrap gap-2">
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              aria-disabled={text.trim() === ''}
              className={`${buttonClass()} ${text.trim() === '' ? 'pointer-events-none opacity-50' : ''}`}
              onClick={() => {
                if (!sent.isSuccess) sent.mutate();
              }}
            >
              {t('openWhatsapp')}
            </a>
            <Button type="button" variant="secondary" onClick={() => setWriting(false)}>
              {tCommon('cancel')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
