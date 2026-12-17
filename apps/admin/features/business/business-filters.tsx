'use client';

import {
  GARAGE_STATUSES,
  type GarageStatus,
  SUBSCRIPTION_PAYMENT_METHODS,
  type SubscriptionPaymentMethod,
  businessQuerySchema,
} from '@gearva/contracts';
import { Button, Field, Input, Select } from '@gearva/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { todayUtc } from '@/lib/format';

const PERIODS = ['last12', 'thisMonth', 'lastMonth', 'thisYear', 'lastYear', 'custom'] as const;
type PeriodName = (typeof PERIODS)[number];

export interface BusinessFilters {
  period: PeriodName;
  from: string;
  to: string;
  q: string;
  method: SubscriptionPaymentMethod | '';
  status: GarageStatus | '';
}

/** The days of a named period, up to today (UTC days, as payments are recorded). */
function periodDays(name: Exclude<PeriodName, 'custom'>): { from: string; to: string } {
  const today = todayUtc();
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;
  const ymd = (y: number, m: number, d: number) =>
    new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
  switch (name) {
    case 'last12':
      return { from: ymd(year, month - 11, 1), to: today };
    case 'thisMonth':
      return { from: ymd(year, month, 1), to: today };
    case 'lastMonth':
      return { from: ymd(year, month - 1, 1), to: ymd(year, month, 0) };
    case 'thisYear':
      return { from: ymd(year, 0, 1), to: today };
    case 'lastYear':
      return { from: ymd(year - 1, 0, 1), to: ymd(year - 1, 11, 31) };
  }
}

export const startFilters = (): BusinessFilters => ({
  period: 'last12',
  ...periodDays('last12'),
  q: '',
  method: '',
  status: '',
});

/** The API's own rule, so a half-typed year is never sent. */
export const validDays = ({ from, to }: BusinessFilters) =>
  !!from && !!to && businessQuerySchema.safeParse({ from, to }).success;

/** When, which garage, how it was paid and the garage's status. Lists apply at once. */
export function BusinessFilterBar({
  filters,
  onChange,
}: {
  filters: BusinessFilters;
  onChange: (filters: BusinessFilters) => void;
}) {
  const t = useTranslations('business');
  const tStatus = useTranslations('status');
  const tMethod = useTranslations('subscription.methods');
  const [draft, setDraft] = useState(filters.q);
  const set = (change: Partial<BusinessFilters>) => onChange({ ...filters, ...change });
  const filtered =
    filters.period !== 'last12' || !!filters.q || !!filters.method || !!filters.status;

  return (
    <form
      className="rounded-xl border border-line bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault();
        set({ q: draft.trim() });
      }}
    >
      <div className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_1.5fr_auto]">
        <Field label={t('filters.period')}>
          <Select
            value={filters.period}
            onChange={(e) => {
              const period = e.target.value as PeriodName;
              set(period === 'custom' ? { period } : { period, ...periodDays(period) });
            }}
          >
            {PERIODS.map((p) => (
              <option key={p} value={p}>
                {t(`periods.${p}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('filters.method')}>
          <Select
            value={filters.method}
            onChange={(e) => set({ method: e.target.value as BusinessFilters['method'] })}
          >
            <option value="">{t('filters.all')}</option>
            {SUBSCRIPTION_PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {tMethod(m)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('filters.status')}>
          <Select
            value={filters.status}
            onChange={(e) => set({ status: e.target.value as BusinessFilters['status'] })}
          >
            <option value="">{t('filters.all')}</option>
            {GARAGE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {tStatus(s)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('filters.garage')}>
          <Input
            type="search"
            maxLength={100}
            placeholder={t('filters.garageHint')}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              if (e.target.value === '' && filters.q) set({ q: '' });
            }}
          />
        </Field>
        <div className="flex gap-2">
          <Button type="submit" variant="secondary">
            {t('filters.search')}
          </Button>
          {filtered && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setDraft('');
                onChange(startFilters());
              }}
            >
              {t('filters.clear')}
            </Button>
          )}
        </div>
      </div>
      {filters.period === 'custom' && (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <Field label={t('filters.from')}>
            <Input
              type="date"
              className="w-44"
              value={filters.from}
              onChange={(e) => set({ from: e.target.value })}
            />
          </Field>
          <Field label={t('filters.to')}>
            <Input
              type="date"
              className="w-44"
              value={filters.to}
              onChange={(e) => set({ to: e.target.value })}
            />
          </Field>
          {!validDays(filters) && (
            <p className="pb-3 text-xs text-bad-ink" role="alert">
              {t('badDays')}
            </p>
          )}
        </div>
      )}
    </form>
  );
}
