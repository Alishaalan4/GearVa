'use client';

import type { Paginated, SearchResult } from '@gearva/contracts';
import { buttonClass, Input } from '@gearva/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { Pager } from '@/components/pager';
import { CarStatusPill } from '@/features/vehicles/car-status-pill';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/api';
import { useDistance } from '@/lib/format';
import { useDebouncedValue } from '@/lib/use-debounced-value';

const PAGE_SIZE = 20;

/** Only digits, spaces and + - ( ) . : probably a phone, carried to "add customer". */
const looksLikePhone = (q: string) => /^[\d\s+\-().]{6,}$/.test(q);

/**
 * flow.md 3.3 (step 7.12): every car of the garage at once, with its km and status, and
 * one box that narrows them by plate, phone or name as you type. A row opens the car, or
 * the customer when they have no car yet.
 */
export function SearchPanel() {
  const t = useTranslations('search');
  const tCommon = useTranslations('common');
  const distance = useDistance();
  const [text, setText] = useState('');
  const q = useDebouncedValue(text.trim());
  const [page, setPage] = useState(1);

  const results = useQuery({
    queryKey: ['search', q, page],
    queryFn: () =>
      api<Paginated<SearchResult>>(
        `/v1/search?q=${encodeURIComponent(q)}&page=${page}&pageSize=${PAGE_SIZE}`,
      ),
    placeholderData: keepPreviousData,
  });

  const newCustomerHref = looksLikePhone(text.trim())
    ? { pathname: '/customers/new', query: { phone: text.trim() } }
    : '/customers/new';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold">{t('title')}</h1>
          <p className="text-sm text-muted">{t('subtitle')}</p>
        </div>
        <Link href={newCustomerHref} className={buttonClass()}>
          {t('addCustomer')}
        </Link>
      </div>

      <div className="space-y-3 rounded-2xl border border-line bg-card p-4 sm:p-5">
        <Input
          type="search"
          autoFocus
          enterKeyHint="search"
          className="py-3 text-base"
          placeholder={t('placeholder')}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setPage(1);
          }}
          aria-label={t('placeholder')}
        />

        <ApiErrorAlert error={results.error} />
        {results.isPending && <p className="text-sm text-muted">{tCommon('loading')}</p>}
        {results.data && results.data.items.length === 0 && (
          <p className="px-1 py-2 text-sm text-muted">{q ? t('empty') : t('none')}</p>
        )}

        <ul className="space-y-2.5">
          {results.data?.items.map((r) => (
            <li key={`${r.customer.id}:${r.vehicle?.id ?? ''}`}>
              <Link
                href={r.vehicle ? `/vehicles/${r.vehicle.id}` : `/customers/${r.customer.id}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-line px-4 py-3 hover:border-ink"
              >
                <div className="min-w-0">
                  {r.vehicle ? (
                    <>
                      <p className="font-mono text-lg font-bold" dir="ltr">
                        {r.vehicle.plate}
                      </p>
                      <p className="truncate text-sm text-soft-ink" dir="auto">
                        {r.vehicle.make} {r.vehicle.model}
                        {r.vehicle.year ? ` ${r.vehicle.year}` : ''} · {r.customer.name}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="font-bold">{r.customer.name}</p>
                      <p className="text-sm text-muted">
                        <span dir="ltr">{r.customer.phone ?? r.customer.email}</span> · {t('noCar')}
                      </p>
                    </>
                  )}
                </div>
                {r.vehicle && (
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <p className="text-sm font-bold">
                      {distance(r.vehicle.currentKm, r.vehicle.distanceUnit)}
                    </p>
                    <CarStatusPill status={r.vehicle.status} />
                  </div>
                )}
              </Link>
            </li>
          ))}
        </ul>

        {results.data && (
          <Pager page={page} total={results.data.total} pageSize={PAGE_SIZE} onPage={setPage} />
        )}
      </div>
    </div>
  );
}
