'use client';

import type { BusinessPayment, Paginated } from '@gearva/contracts';
import { Pill } from '@gearva/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { Pager } from '@/components/pager';
import { Table, Td } from '@/components/table';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/api';
import { useDates, useMoney } from '@/lib/format';

const PAGE_SIZE = 10;

/**
 * The payments behind the totals (flow.md 11.5): who paid, when, how much, how, for which
 * period, and which admin recorded it. `filters` is the page's query string.
 */
export function PaymentsTable({ filters }: { filters: string }) {
  const t = useTranslations('business');
  const tCommon = useTranslations('common');
  const tMethod = useTranslations('subscription.methods');
  const money = useMoney();
  const { day } = useDates();
  const [page, setPage] = useState(1);
  const payments = useQuery({
    queryKey: ['business', 'payments', filters, page],
    queryFn: () =>
      api<Paginated<BusinessPayment>>(
        `/admin/v1/business/payments?${filters}&page=${page}&pageSize=${PAGE_SIZE}`,
      ),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="space-y-3">
      <ApiErrorAlert error={payments.error} />
      <Table
        head={[
          t('columns.garage'),
          t('columns.amount'),
          t('columns.when'),
          t('columns.how'),
          t('columns.covers'),
          t('columns.recordedBy'),
        ]}
        loading={payments.isPending && tCommon('loading')}
        empty={payments.data?.total === 0 && t('noPayments')}
      >
        {payments.data?.items.map((p) => (
          <tr key={p.id} className="align-top hover:bg-soft">
            <Td>
              <Link href={`/garages/${p.garage.id}`} className="font-semibold hover:underline">
                {p.garage.name}
              </Link>
              {p.note && (
                <p className="max-w-64 truncate text-xs text-muted" title={p.note} dir="auto">
                  {p.note}
                </p>
              )}
            </Td>
            <Td className="whitespace-nowrap">
              <span className="font-extrabold tabular-nums">{money(p.amountCents)}</span>{' '}
              <Pill tone={p.isFirst ? 'ok' : 'soft'}>{t(p.isFirst ? 'first' : 'renewal')}</Pill>
            </Td>
            <Td className="whitespace-nowrap">{day(p.paidOn)}</Td>
            <Td className="whitespace-nowrap">{tMethod(p.method)}</Td>
            <Td className="text-xs">
              <p className="whitespace-nowrap">
                {t('dates', { from: day(p.periodStart), to: day(p.newExpiryDate) })}
              </p>
              {p.extraBranches > 0 && (
                <p className="text-muted">{t('extraBranches', { count: p.extraBranches })}</p>
              )}
            </Td>
            <Td className="whitespace-nowrap">{p.recordedBy}</Td>
          </tr>
        ))}
      </Table>
      {payments.data && payments.data.total > PAGE_SIZE && (
        <Pager
          page={page}
          pageSize={PAGE_SIZE}
          total={payments.data.total}
          totalText={t('paymentCount', { count: payments.data.total })}
          onPage={setPage}
        />
      )}
    </div>
  );
}
