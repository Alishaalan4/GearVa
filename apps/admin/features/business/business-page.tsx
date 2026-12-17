'use client';

import {
  type BusinessView,
  GARAGE_STATUSES,
  SUBSCRIPTION_PAYMENT_METHODS,
} from '@gearva/contracts';
import { Card } from '@gearva/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/api';
import { useDates, useMoney } from '@/lib/format';
import { BarList, RevenueChart } from './business-charts';
import { BusinessFilterBar, startFilters, validDays } from './business-filters';
import { PaymentsTable } from './payments-table';

function Stat({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-card p-4 sm:p-5">
      <p className="text-xs font-semibold text-muted">{label}</p>
      <p className="mt-1 text-3xl font-extrabold">{value}</p>
      <div className="mt-2 space-y-0.5 text-xs text-muted">{children}</div>
    </section>
  );
}

function Line({ label, value }: { label: ReactNode; value: string }) {
  return (
    <div className="flex justify-between gap-3 py-2">
      <dt className="text-muted">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/**
 * flow.md 11.5 (step 7.32): Gearva's own subscription revenue and growth. Filters, one
 * sentence that sums the period up, totals, the chart, who paid, and how garages stand today.
 */
export function BusinessPage() {
  const t = useTranslations('business');
  const tCommon = useTranslations('common');
  const [filters, setFilters] = useState(startFilters);
  const [applied, setApplied] = useState(filters);
  const params = new URLSearchParams({ from: applied.from, to: applied.to });
  for (const key of ['q', 'method', 'status'] as const) {
    if (applied[key]) params.set(key, applied[key]);
  }
  const query = params.toString();
  const view = useQuery({
    queryKey: ['business', 'view', query],
    queryFn: () => api<BusinessView>(`/admin/v1/business?${query}`),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold">{t('title')}</h1>
        <p className="text-sm text-muted">{t('lead')}</p>
      </div>
      <BusinessFilterBar
        filters={filters}
        onChange={(next) => {
          setFilters(next);
          // Half-typed custom days keep the last good numbers on the page.
          if (validDays(next)) setApplied(next);
        }}
      />
      <ApiErrorAlert error={view.error} />
      {view.isPending && <p className="text-sm text-muted">{tCommon('loading')}</p>}
      {view.data && !view.error && (
        <div className={`space-y-5 transition ${view.isPlaceholderData ? 'opacity-60' : ''}`}>
          <Report view={view.data} />
          <section className="space-y-3">
            <div>
              <h2 className="text-base font-bold">{t('whoPaid')}</h2>
              <p className="text-xs text-muted">{t('whoPaidHint')}</p>
            </div>
            <PaymentsTable key={query} filters={query} />
          </section>
        </div>
      )}
    </div>
  );
}

function Report({ view: b }: { view: BusinessView }) {
  const t = useTranslations('business');
  const tStatus = useTranslations('status');
  const tMethod = useTranslations('subscription.methods');
  const money = useMoney();
  const format = useFormatter();
  const { day } = useDates();
  const n = (v: number) => format.number(v);
  const total = b.totals;
  const before = b.previous;
  const change = total.revenueCents - before.revenueCents;

  return (
    <>
      <section className="rounded-xl bg-tint p-4 sm:p-5">
        <p className="text-xs font-semibold text-muted">
          {t('dates', { from: day(b.from), to: day(b.to) })}
        </p>
        <p className="mt-1 text-lg font-bold">
          {total.payments
            ? t('summary', {
                amount: money(total.revenueCents),
                payments: total.payments,
                garages: total.payingGarages,
              })
            : t('summaryNone')}
        </p>
        <p className="mt-1 text-sm">
          {t('summaryGarages', { created: total.newGarages, lost: total.lostGarages })}
        </p>
      </section>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('revenue')} value={money(total.revenueCents)}>
          <p>
            {change !== 0 && before.revenueCents > 0 && (
              <span className="font-semibold text-ink">
                {change > 0 ? '▲' : '▼'}{' '}
                {format.number(Math.abs(change) / before.revenueCents, {
                  style: 'percent',
                  maximumFractionDigits: 0,
                })}
                {' · '}
              </span>
            )}
            {t('before', { amount: money(before.revenueCents) })}
          </p>
          <p>{t('dates', { from: day(before.from), to: day(before.to) })}</p>
        </Stat>
        <Stat label={t('payments')} value={n(total.payments)}>
          <p>{t('firstCount', { count: total.firstPayments })}</p>
          <p>{t('renewalCount', { count: total.renewals })}</p>
        </Stat>
        <Stat
          label={t('average')}
          value={money(total.payments ? Math.round(total.revenueCents / total.payments) : 0)}
        >
          <p>{t('payingGarages', { count: total.payingGarages })}</p>
        </Stat>
        <Stat label={t('newGarages')} value={n(total.newGarages)}>
          <p>{t('before', { amount: n(before.newGarages) })}</p>
          <p>{t('lostCount', { count: total.lostGarages })}</p>
        </Stat>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card
          title={t(b.series[0]?.key.length === 10 ? 'byDay' : 'byMonth')}
          className="min-w-0 xl:col-span-2"
        >
          <RevenueChart key={`${b.from}${b.to}`} series={b.series} />
        </Card>
        <Card title={t('today')}>
          <p className="-mt-2 mb-4 text-xs text-muted">{t('todayHint')}</p>
          <BarList
            empty={t('noGarages')}
            rows={GARAGE_STATUSES.map((s) => ({
              key: s,
              name: tStatus(s),
              amount: b.now.byStatus[s],
              value: n(b.now.byStatus[s]),
            }))}
          />
          <dl className="mt-4 divide-y divide-line border-t border-line text-sm">
            <Line label={t('allGarages')} value={n(b.now.paid + b.now.unpaid)} />
            <Line label={t('paidOnce')} value={n(b.now.paid)} />
            <Line label={t('neverPaid')} value={n(b.now.unpaid)} />
            <Line
              label={
                <Link href="/monitoring" className="text-brand-ink underline">
                  {t('endingSoon')}
                </Link>
              }
              value={n(b.now.endingSoon)}
            />
            <Line label={t('allTime')} value={money(b.now.allTime.revenueCents)} />
          </dl>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={t('topGarages')} className="min-w-0 lg:col-span-2">
          <BarList
            empty={t('noPayments')}
            rows={b.topGarages.map((g) => ({
              key: g.id,
              name: (
                <Link href={`/garages/${g.id}`} className="hover:underline">
                  {g.name}
                </Link>
              ),
              amount: g.revenueCents,
              value: money(g.revenueCents),
              note: t('paymentCount', { count: g.payments }),
            }))}
          />
        </Card>
        <Card title={t('howPaid')}>
          <BarList
            empty={t('noPayments')}
            rows={SUBSCRIPTION_PAYMENT_METHODS.map((m) => ({
              key: m,
              name: tMethod(m),
              amount: b.byMethod[m].revenueCents,
              value: money(b.byMethod[m].revenueCents),
              note: t('paymentCount', { count: b.byMethod[m].payments }),
            }))}
          />
        </Card>
      </div>
    </>
  );
}
