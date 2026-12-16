'use client';

import {
  type CreateGarageServiceInput,
  type GarageServiceItem,
  type UpdateGarageServiceInput,
  createGarageServiceSchema,
} from '@gearva/contracts';
import { Alert, Button, Card, Field, Input, Pill } from '@gearva/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { useAdmin } from '@/features/auth/use-admin';
import { api, apiPatch, apiPost } from '@/lib/api';

/**
 * Step 7.28 (flow.md 11.4): services only this garage offers, next to the default ones
 * (Settings). Super admins add, change and hide them; other admins look.
 */
export function GarageServicesCard({ garageId }: { garageId: string }) {
  const t = useTranslations('garageServices');
  const tCommon = useTranslations('common');
  const format = useFormatter();
  const queryClient = useQueryClient();
  const canChange = useAdmin().data?.role === 'SUPER_ADMIN';
  const [editing, setEditing] = useState<GarageServiceItem | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const url = `/admin/v1/garages/${garageId}/service-types`;
  const key = ['garage', garageId, 'service-types'];
  const services = useQuery({
    queryKey: key,
    queryFn: () => api<GarageServiceItem[]>(url),
  });
  const save = useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string | null;
      body: CreateGarageServiceInput | UpdateGarageServiceInput;
    }) =>
      id
        ? apiPatch<GarageServiceItem>(`${url}/${id}`, body)
        : apiPost<GarageServiceItem>(url, body),
    onMutate: () => setNotice(null),
    onSuccess: (item) => {
      void queryClient.invalidateQueries({ queryKey: key });
      setEditing(null);
      setNotice(t(item.isActive ? 'saved' : 'nowHidden', { name: item.nameEn }));
    },
  });
  const open = (item: GarageServiceItem | 'new' | null) => {
    save.reset();
    setNotice(null);
    setEditing(item);
  };
  const interval = (s: GarageServiceItem) =>
    [
      s.defaultIntervalKm !== null && t('everyKm', { km: format.number(s.defaultIntervalKm) }),
      s.defaultIntervalMonths !== null && t('everyMonths', { count: s.defaultIntervalMonths }),
    ]
      .filter(Boolean)
      .join(' · ') || t('noInterval');

  return (
    <Card title={t('title')}>
      <div className="space-y-3">
        <p className="text-xs text-muted">{t('hint')}</p>
        {notice && <Alert tone="success">{notice}</Alert>}
        {services.isPending && <p className="text-sm text-muted">{tCommon('loading')}</p>}
        <ApiErrorAlert error={services.error ?? (editing ? null : save.error)} />
        {services.data?.length === 0 && <p className="text-sm text-muted">{t('none')}</p>}
        <ul className="divide-y divide-line text-sm">
          {services.data?.map((s) => (
            <li key={s.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
              {editing !== 'new' && editing?.id === s.id ? (
                <ServiceForm
                  service={s}
                  pending={save.isPending}
                  error={save.error}
                  onSubmit={(body) => save.mutate({ id: s.id, body })}
                  onCancel={() => open(null)}
                />
              ) : (
                <>
                  <div>
                    <p className="flex flex-wrap items-center gap-2">
                      <span>
                        <span className="font-medium">{s.nameEn}</span> · {s.nameAr}
                      </span>
                      {!s.isActive && <Pill>{t('hidden')}</Pill>}
                    </p>
                    <p className="text-xs text-muted">{interval(s)}</p>
                  </div>
                  {canChange && (
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="secondary" onClick={() => open(s)}>
                        {t('edit')}
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={save.isPending}
                        onClick={() => {
                          setEditing(null);
                          save.mutate({ id: s.id, body: { isActive: !s.isActive } });
                        }}
                      >
                        {s.isActive ? t('hide') : t('show')}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
        {!canChange ? (
          <p className="text-xs text-muted">{t('superOnly')}</p>
        ) : editing === 'new' ? (
          <ServiceForm
            service={null}
            pending={save.isPending}
            error={save.error}
            onSubmit={(body) => save.mutate({ id: null, body })}
            onCancel={() => open(null)}
          />
        ) : (
          <Button type="button" variant="secondary" onClick={() => open('new')}>
            {t('add')}
          </Button>
        )}
      </div>
    </Card>
  );
}

/** Empty means "no interval"; anything else must be a whole number. */
const whole = (s: string) => (s.trim() === '' ? null : /^\d+$/.test(s.trim()) ? Number(s) : -1);
const text = (n: number | null | undefined) => (n == null ? '' : String(n));

function ServiceForm({
  service,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  service: GarageServiceItem | null;
  pending: boolean;
  error: unknown;
  onSubmit: (values: CreateGarageServiceInput) => void;
  onCancel: () => void;
}) {
  const t = useTranslations('garageServices');
  const tCommon = useTranslations('common');
  const [nameEn, setNameEn] = useState(service?.nameEn ?? '');
  const [nameAr, setNameAr] = useState(service?.nameAr ?? '');
  const [km, setKm] = useState(text(service?.defaultIntervalKm));
  const [months, setMonths] = useState(text(service?.defaultIntervalMonths));
  const [bad, setBad] = useState<string[]>([]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = createGarageServiceSchema.safeParse({
      nameEn,
      nameAr,
      defaultIntervalKm: whole(km),
      defaultIntervalMonths: whole(months),
    });
    setBad(parsed.success ? [] : parsed.error.issues.map((i) => String(i.path[0])));
    if (parsed.success) onSubmit(parsed.data);
  };
  const problem = (field: string, message: string) => (bad.includes(field) ? message : undefined);
  return (
    <form className="w-full space-y-3" noValidate onSubmit={submit}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('nameEn')} error={problem('nameEn', t('invalidName'))}>
          <Input
            name="nameEn"
            dir="ltr"
            value={nameEn}
            onChange={(e) => setNameEn(e.target.value)}
          />
        </Field>
        <Field label={t('nameAr')} error={problem('nameAr', t('invalidName'))}>
          <Input
            name="nameAr"
            dir="rtl"
            value={nameAr}
            onChange={(e) => setNameAr(e.target.value)}
          />
        </Field>
        <Field label={t('km')} error={problem('defaultIntervalKm', t('invalidKm'))}>
          <Input
            name="km"
            inputMode="numeric"
            dir="ltr"
            value={km}
            onChange={(e) => setKm(e.target.value)}
          />
        </Field>
        <Field label={t('months')} error={problem('defaultIntervalMonths', t('invalidMonths'))}>
          <Input
            name="months"
            inputMode="numeric"
            dir="ltr"
            value={months}
            onChange={(e) => setMonths(e.target.value)}
          />
        </Field>
      </div>
      <p className="text-xs text-muted">{t('intervalHint')}</p>
      <ApiErrorAlert error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {service ? t('save') : t('add')}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          {tCommon('cancel')}
        </Button>
      </div>
    </form>
  );
}
