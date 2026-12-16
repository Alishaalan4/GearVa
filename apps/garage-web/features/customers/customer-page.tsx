'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  type CustomerDetail,
  type StaffRole,
  type UpdateCustomerInput,
  updateCustomerSchema,
} from '@gearva/contracts';
import { Alert, Button, buttonClass, Card, Field, Input, Pill, Textarea } from '@gearva/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { ApiErrorAlert } from '@/components/api-error';
import { useStaff } from '@/features/auth/use-staff';
import { Link } from '@/i18n/navigation';
import { ApiError, api, apiPatch, apiPost } from '@/lib/api';
import { useDistance } from '@/lib/format';
import { WhatsappMessage } from './whatsapp-message';

/** flow.md 3.1, 3.2.1: the customer's file, their cars, and "Add car". */
export function CustomerPage({ customerId, existing }: { customerId: string; existing: boolean }) {
  const t = useTranslations('customers');
  const tCommon = useTranslations('common');
  const distance = useDistance();
  const [editing, setEditing] = useState(false);

  const customer = useQuery({
    queryKey: ['customer', customerId],
    queryFn: () => api<CustomerDetail>(`/v1/customers/${customerId}`),
    // Each load writes a customer.view audit row (flow.md 12): no refetch on tab focus.
    refetchOnWindowFocus: false,
  });

  if (customer.isPending) return <p className="text-sm text-muted">{tCommon('loading')}</p>;
  if (customer.error) {
    const missing = customer.error instanceof ApiError && customer.error.status === 404;
    return missing ? <Alert>{t('notFound')}</Alert> : <ApiErrorAlert error={customer.error} />;
  }
  const c = customer.data;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <Link href="/" className="text-sm text-muted hover:text-ink">
        {tCommon('backToSearch')}
      </Link>
      {existing && <Alert tone="success">{t('existing', { name: c.name })}</Alert>}

      <Card>
        {editing ? (
          <EditCustomer customer={c} onDone={() => setEditing(false)} />
        ) : (
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h1 className="text-2xl font-extrabold">{c.name}</h1>
              {c.phone && (
                <p className="text-muted" dir="ltr">
                  {c.phone}
                </p>
              )}
              {c.email && (
                <p className="text-sm text-muted" dir="ltr">
                  {c.email}
                </p>
              )}
              {c.notes && <p className="whitespace-pre-line text-sm text-muted">{c.notes}</p>}
              <div className="flex flex-wrap gap-2 pt-1 text-xs">
                {c.remindersOptOut && <Pill tone="brand">{t('remindersOptOut')}</Pill>}
                {c.marketingOptOut && <Pill tone="brand">{t('marketingOptOut')}</Pill>}
                {c.branches.map((b) => (
                  <Pill key={b.id}>{b.name}</Pill>
                ))}
              </div>
            </div>
            <Button type="button" variant="secondary" onClick={() => setEditing(true)}>
              {tCommon('edit')}
            </Button>
          </div>
        )}
      </Card>

      <OwnerAppCard customer={c} />
      <WhatsappMessage customerId={c.id} hasPhone={c.phone !== null} />

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">{t('cars')}</h2>
          <Link href={`/customers/${c.id}/vehicles/new`} className={buttonClass()}>
            {t('addCar')}
          </Link>
        </div>
        {c.vehicles.length === 0 && <p className="text-sm text-muted">{t('noCars')}</p>}
        <ul className="space-y-2">
          {c.vehicles.map((v) => (
            <li key={v.id}>
              <Link
                href={`/vehicles/${v.id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-card p-4 hover:border-ink"
              >
                <div>
                  <p className="text-lg font-extrabold" dir="ltr">
                    {v.plate}
                  </p>
                  <p className="text-sm text-soft-ink">
                    {v.make} {v.model}
                    {v.year ? ` · ${v.year}` : ''}
                  </p>
                </div>
                <p className="text-sm text-muted">{distance(v.currentKm, v.distanceUnit)}</p>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Who may reset a customer's app password (flow.md 2.4); the API checks too. */
const RESET_ROLES: readonly StaffRole[] = ['OWNER', 'MANAGER'];

/**
 * flow.md 2.4 (step 7.23): whether the customer uses the app, how they get in (no invite:
 * their phone or email is enough the first time), and the password reset.
 */
function OwnerAppCard({ customer }: { customer: CustomerDetail }) {
  const t = useTranslations('customers.app');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const staff = useStaff();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const reset = useMutation({
    mutationFn: () => apiPost<CustomerDetail>(`/v1/customers/${customer.id}/app-password-reset`),
    onSuccess: (updated) => queryClient.setQueryData(['customer', customer.id], updated),
    onSettled: () => setConfirming(false),
  });
  const canReset = !!staff.data && RESET_ROLES.includes(staff.data.role);
  const active = customer.appStatus === 'ACTIVE';

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">{t('title')}</h2>
            <Pill tone={active ? 'ok' : 'soft'}>{t(`status.${customer.appStatus}`)}</Pill>
          </div>
          <p className="text-sm text-muted">
            {!active
              ? t(
                  customer.phone && customer.email
                    ? 'howBoth'
                    : customer.phone
                      ? 'howPhone'
                      : 'howEmail',
                )
              : customer.appSince
                ? t('activeSince', {
                    date: format.dateTime(new Date(customer.appSince), { dateStyle: 'medium' }),
                  })
                : t('activeText')}
          </p>
        </div>
        {canReset && active && !confirming && (
          <Button type="button" variant="secondary" onClick={() => setConfirming(true)}>
            {t('reset')}
          </Button>
        )}
      </div>
      {confirming && (
        <div className="mt-3 space-y-3 border-t border-line pt-3">
          <p className="text-sm">{t('resetConfirm')}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={reset.isPending} onClick={() => reset.mutate()}>
              {t('reset')}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>
              {tCommon('cancel')}
            </Button>
          </div>
        </div>
      )}
      {reset.isSuccess && !active && (
        <div className="mt-3">
          <Alert tone="success">{t('resetDone')}</Alert>
        </div>
      )}
      {reset.error && (
        <div className="mt-3">
          <ApiErrorAlert error={reset.error} />
        </div>
      )}
    </Card>
  );
}

/** The garage's own data about the customer; the phone is the owner's identity. */
function EditCustomer({ customer, onDone }: { customer: CustomerDetail; onDone: () => void }) {
  const t = useTranslations('customers');
  const tCommon = useTranslations('common');
  const queryClient = useQueryClient();
  const form = useForm<z.input<typeof updateCustomerSchema>, unknown, UpdateCustomerInput>({
    resolver: zodResolver(updateCustomerSchema),
    defaultValues: {
      name: customer.name,
      notes: customer.notes ?? '',
      email: customer.email ?? '',
      remindersOptOut: customer.remindersOptOut,
      marketingOptOut: customer.marketingOptOut,
    },
  });
  const { errors } = form.formState;
  const save = useMutation({
    mutationFn: (values: UpdateCustomerInput) =>
      apiPatch<CustomerDetail>(`/v1/customers/${customer.id}`, values),
    onSuccess: (updated) => {
      queryClient.setQueryData(['customer', customer.id], updated);
      void queryClient.invalidateQueries({ queryKey: ['customers'] });
      void queryClient.invalidateQueries({ queryKey: ['search'] });
      onDone();
    },
  });

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={form.handleSubmit((values) => save.mutate(values))}
    >
      <Field label={t('name')} error={errors.name && t('invalid.name')}>
        <Input aria-invalid={!!errors.name} {...form.register('name')} />
      </Field>
      {customer.phone ? (
        <Field label={t('phone')} hint={t('phoneFixed')}>
          <Input value={customer.phone} dir="ltr" disabled readOnly />
        </Field>
      ) : (
        <Field
          label={t('phone')}
          hint={t('phoneAddHint')}
          error={errors.phone && t('invalid.phone')}
        >
          <Input
            type="tel"
            inputMode="tel"
            dir="ltr"
            aria-invalid={!!errors.phone}
            {...form.register('phone', { setValueAs: (v) => v || undefined })}
          />
        </Field>
      )}
      <Field label={t('email')} hint={t('emailHint')} error={errors.email && t('invalid.email')}>
        <Input
          type="email"
          inputMode="email"
          autoComplete="off"
          dir="ltr"
          aria-invalid={!!errors.email}
          {...form.register('email')}
        />
      </Field>
      <Field label={t('notes')} error={errors.notes && t('invalid.notes')}>
        <Textarea rows={2} {...form.register('notes')} />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" {...form.register('remindersOptOut')} />
        {t('remindersOptOut')}
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" {...form.register('marketingOptOut')} />
        {t('marketingOptOut')}
      </label>
      <ApiErrorAlert error={save.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>
          {tCommon('save')}
        </Button>
        <Button type="button" variant="secondary" onClick={onDone}>
          {tCommon('cancel')}
        </Button>
      </div>
    </form>
  );
}
