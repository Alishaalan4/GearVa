'use client';

import type { CustomerListItem, Paginated } from '@gearva/contracts';
import { buttonClass, Input } from '@gearva/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { Pager } from '@/components/pager';
import { CarStatusPill } from '@/features/vehicles/car-status-pill';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';

const PAGE_SIZE = 20;

/**
 * All customers of the garage, newest first, one page at a time (README 5.4: lists are
 * paginated and rate limited, and there is no export). Every role (decision 2026-10-27).
 * Step 7.13: each row shows the phone, the plates and the most urgent car status, and the
 * box also finds a plate.
 */
export function CustomerList() {
  const t = useTranslations('customerList');
  const tCommon = useTranslations('common');
  const [text, setText] = useState('');
  const q = useDebouncedValue(text.trim());
  const [page, setPage] = useState(1);

  const customers = useQuery({
    queryKey: ['customers', q, page],
    queryFn: () =>
      api<Paginated<CustomerListItem>>(
        `/v1/customers?page=${page}&pageSize=${PAGE_SIZE}${q ? `&q=${encodeURIComponent(q)}` : ''}`,
      ),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold">{t('title')}</h1>
          {customers.data && (
            <p className="text-sm text-muted">{t('total', { count: customers.data.total })}</p>
          )}
        </div>
        <Link href="/customers/new" className={buttonClass()}>
          {t('add')}
        </Link>
      </div>

      <div className="space-y-3 rounded-2xl border border-line bg-card p-4 sm:p-5">
        <Input
          type="search"
          placeholder={t('filter')}
          aria-label={t('filter')}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setPage(1);
          }}
        />

        <ApiErrorAlert error={customers.error} />
        {customers.isPending && <p className="text-sm text-muted">{tCommon('loading')}</p>}
        {customers.data?.items.length === 0 && (
          <p className="px-1 py-2 text-sm text-muted">{q ? t('noMatch') : t('empty')}</p>
        )}

        <ul className="space-y-2.5">
          {customers.data?.items.map((c) => (
            <li key={c.id}>
              <Link
                href={`/customers/${c.id}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-line px-4 py-3 hover:border-ink"
              >
                <div className="min-w-0">
                  <p className="font-bold">{c.name}</p>
                  <p className="truncate text-sm text-soft-ink">
                    <span dir="ltr">{c.phone}</span> ·{' '}
                    {c.plates.length > 0 ? (
                      <span dir="ltr">{c.plates.join(', ')}</span>
                    ) : (
                      t('noCar')
                    )}
                  </p>
                </div>
                <div className="shrink-0">
                  <CarStatusPill status={c.status} />
                </div>
              </Link>
            </li>
          ))}
        </ul>

        {customers.data && (
          <Pager page={page} total={customers.data.total} pageSize={PAGE_SIZE} onPage={setPage} />
        )}
      </div>
    </div>
  );
}
