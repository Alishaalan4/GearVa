'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  type GarageDetail as Garage,
  type GarageLinkResponse,
  type LinkMessage,
  type SuspendGarageInput,
  suspendGarageSchema,
} from '@gearva/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { ApiErrorAlert } from '@/components/api-error';
import { Alert, Button, Card, Field, Textarea } from '@gearva/ui';
import { WhatsappLink } from '@gearva/ui/whatsapp-link';
import { useWhatsappLinkTexts } from '@/features/users/whatsapp-link-texts';
import { useAdmin } from '@/features/auth/use-admin';
import { Link } from '@/i18n/navigation';
import { ApiError, api, apiPost } from '@/lib/api';
import { useDates } from '@/lib/format';
import { BranchesCard } from './branches-card';
import { GarageServicesCard } from './garage-services-card';
import { ReminderSettingsCard } from './reminder-settings-card';
import { StatusBadge } from './status-badge';
import { SubscriptionCard } from './subscription-card';
import { ViewAsCard } from './view-as-card';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-2 py-2 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

/**
 * One garage: account details, owner access links, suspension, subscription, view as
 * garage, branches (flow.md 2.1, 11.1, 11.3).
 */
export function GarageDetail({ garageId }: { garageId: string }) {
  const t = useTranslations('garageDetail');
  const tCommon = useTranslations('common');
  const tLocales = useTranslations('locales');
  const format = useFormatter();
  const { endDay } = useDates();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [link, setLink] = useState<LinkMessage | null>(null);
  const linkTexts = useWhatsappLinkTexts();
  const isSuper = useAdmin().data?.role === 'SUPER_ADMIN';

  const garage = useQuery({
    queryKey: ['garage', garageId],
    queryFn: () => api<Garage>(`/admin/v1/garages/${garageId}`),
  });

  // Every action answers with the updated garage, so the page updates without a reload.
  const action = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown; done: string }) =>
      apiPost<Garage & Partial<GarageLinkResponse>>(`/admin/v1/garages/${garageId}/${path}`, body),
    onMutate: () => {
      setNotice(null);
      setLink(null);
    },
    onSuccess: ({ whatsapp, ...updated }, { done }) => {
      queryClient.setQueryData(['garage', garageId], updated);
      void queryClient.invalidateQueries({ queryKey: ['garages'] });
      if (whatsapp) setLink(whatsapp);
      else setNotice(done);
    },
  });

  const suspendForm = useForm<z.input<typeof suspendGarageSchema>, unknown, SuspendGarageInput>({
    resolver: zodResolver(suspendGarageSchema),
    defaultValues: { reason: '' },
  });

  if (garage.isPending) return <p className="text-sm text-muted">{tCommon('loading')}</p>;
  if (garage.error) {
    const missing = garage.error instanceof ApiError && garage.error.status === 404;
    return missing ? <Alert>{t('notFound')}</Alert> : <ApiErrorAlert error={garage.error} />;
  }

  const g = garage.data;
  const date = (iso: string | null) =>
    iso ? format.dateTime(new Date(iso), { dateStyle: 'medium' }) : tCommon('none');
  const dateTime = (iso: string | null) =>
    iso
      ? format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' })
      : tCommon('none');

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Link href="/garages" className="text-sm text-muted hover:text-ink">
          {t('backToList')}
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-extrabold">{g.name}</h1>
          <StatusBadge status={g.status} />
          {isSuper && (
            <Link
              href={{ pathname: '/audit', query: { garageId: g.id } }}
              className="text-sm text-brand-ink underline"
            >
              {t('auditLog')}
            </Link>
          )}
        </div>
      </div>

      {notice && <Alert tone="success">{notice}</Alert>}
      <ApiErrorAlert error={action.error} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title={t('overview')}>
          <dl className="divide-y divide-line">
            <Row label={t('email')}>
              <span dir="ltr">{g.email}</span>
            </Row>
            <Row label={t('phone')}>
              <span dir="ltr">{g.phone}</span>
            </Row>
            <Row label={t('location')}>{g.locationText}</Row>
            <Row label={t('language')}>{tLocales(g.defaultLocale)}</Row>
            <Row label={t('timezone')}>
              <span dir="ltr">{g.timezone}</span>
            </Row>
            {g.trialEndsAt && <Row label={t('trialEnds')}>{endDay(g.trialEndsAt)}</Row>}
            {g.expiresAt && <Row label={t('paidUntil')}>{endDay(g.expiresAt)}</Row>}
            <Row label={t('createdAt')}>{date(g.createdAt)}</Row>
            <Row label={t('lastLogin')}>{dateTime(g.lastLoginAt)}</Row>
          </dl>
        </Card>

        <Card title={t('owner')}>
          {g.owner ? (
            <div className="space-y-4">
              <dl className="divide-y divide-line">
                <Row label={t('owner')}>{g.owner.name}</Row>
                <Row label={t('email')}>
                  <span dir="ltr">{g.owner.email}</span>
                </Row>
                <Row label={t('lastLogin')}>{dateTime(g.owner.lastLoginAt)}</Row>
              </dl>
              <p className="text-sm text-muted">
                {g.owner.hasPassword ? t('passwordSet') : t('invitePending')}
                {g.owner.linkExpiresAt && (
                  <span className="block text-xs text-muted">
                    {t('linkExpires', { date: dateTime(g.owner.linkExpiresAt) })}
                  </span>
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                {/* the link passes through the sender's hands: super admins only (the API checks) */}
                {isSuper && (
                  <Button
                    variant="secondary"
                    disabled={action.isPending}
                    onClick={() =>
                      action.mutate({
                        path: g.owner?.hasPassword ? 'password-reset' : 'invite',
                        body: { sendBy: 'WHATSAPP' },
                        done: '',
                      })
                    }
                  >
                    {g.owner.hasPassword ? t('resetWhatsapp') : t('inviteWhatsapp')}
                  </Button>
                )}
                <Button
                  variant="secondary"
                  disabled={action.isPending}
                  onClick={() =>
                    action.mutate({
                      path: g.owner?.hasPassword ? 'password-reset' : 'invite',
                      body: { sendBy: 'EMAIL' },
                      done: t(g.owner?.hasPassword ? 'resetSent' : 'inviteSent', {
                        email: g.owner?.email ?? '',
                      }),
                    })
                  }
                >
                  {g.owner.hasPassword ? t('sendReset') : t('resendInvite')}
                </Button>
              </div>
              {isSuper && (
                <p className="text-xs text-muted">{t('whatsappTo', { phone: g.phone })}</p>
              )}
              {link && (
                <WhatsappLink
                  key={link.text}
                  message={link}
                  texts={linkTexts(g.owner.name)}
                  onClose={() => setLink(null)}
                />
              )}
            </div>
          ) : (
            <p className="text-sm text-muted">{t('noOwner')}</p>
          )}
        </Card>

        <Card title={t('suspension')}>
          {g.status === 'SUSPENDED' ? (
            <div className="space-y-3">
              <p className="text-sm">{t('suspendedSince', { date: dateTime(g.suspendedAt) })}</p>
              {g.suspendedReason && (
                <p className="text-sm text-muted">
                  {t('reasonText', { reason: g.suspendedReason })}
                </p>
              )}
              <Button
                disabled={action.isPending}
                onClick={() => action.mutate({ path: 'reactivate', done: t('reactivated') })}
              >
                {t('reactivate')}
              </Button>
            </div>
          ) : (
            <form
              className="space-y-3"
              noValidate
              onSubmit={suspendForm.handleSubmit((values) => {
                action.mutate({ path: 'suspend', body: values, done: t('suspended') });
                suspendForm.reset();
              })}
            >
              <p className="text-sm text-muted">{t('suspendHint')}</p>
              <Field
                label={t('reasonLabel')}
                error={suspendForm.formState.errors.reason && t('reasonInvalid')}
              >
                <Textarea rows={2} {...suspendForm.register('reason')} />
              </Field>
              <Button type="submit" variant="danger" disabled={action.isPending}>
                {t('suspend')}
              </Button>
            </form>
          )}
        </Card>

        <SubscriptionCard garage={g} />

        <ViewAsCard garageId={g.id} garageName={g.name} />

        <BranchesCard garageId={g.id} />

        <GarageServicesCard garageId={g.id} />

        <ReminderSettingsCard garageId={g.id} />
      </div>
    </div>
  );
}
