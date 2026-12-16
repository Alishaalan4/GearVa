'use client';

import type { CustomerListItem, Paginated } from '@gearva/contracts';
import { buttonClass, Input, Select } from '@gearva/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { Pager } from '@/components/pager';
import { useStaff } from '@/features/auth/use-staff';
import { useBranches } from '@/features/branches/use-branches';
import { CarStatusPill } from '@/features/vehicles/car-status-pill';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/api';
import { useDebouncedValue } from '@/lib/use-debounced-value';

const PAGE_SIZE = 20;

/** Step 7.19: one branch's customers, for people of all branches in a garage with several. */
function BranchFilter({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const t = useTranslations('customerList');
  const branches = useBranches().data?.items ?? [];
  if (branches.length < 2) return null;
  return (
    <div className="sm:w-56 sm:shrink-0">
      <Select aria-label={t('branch')} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('allBranches')}</option>
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name} ({b.code})
          </option>
        ))}
      </Select>
    </div>
  );
}

/**
 * All customers of the garage, newest first, one page at a time (README 5.4: lists are
 * paginated and rate limited, and there is no export). Every role (decision 2026-10-27).
 * Step 7.13: each row shows the phone, the plates and the most urgent car status, and the
 * box also finds a plate. People of all branches also see each customer's branches.
 */
export function CustomerList() {
  const t = useTranslations('customerList');
  const tCommon = useTranslations('common');
  const [text, setText] = useState('');
  const q = useDebouncedValue(text.trim());
  const [branchId, setBranchId] = useState('');
  const [page, setPage] = useState(1);
  const { data: me } = useStaff();

  const customers = useQuery({
    queryKey: ['customers', q, branchId, page],
    queryFn: () =>
      api<Paginated<CustomerListItem>>(
        `/v1/customers?page=${page}&pageSize=${PAGE_SIZE}${q ? `&q=${encodeURIComponent(q)}` : ''}${branchId ? `&branchId=${branchId}` : ''}`,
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
        <div className="flex flex-col gap-3 sm:flex-row">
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
          {me && me.branchId === null && (
            <BranchFilter
              value={branchId}
              onChange={(id) => {
                setBranchId(id);
                setPage(1);
              }}
            />
          )}
        </div>

        <ApiErrorAlert error={customers.error} />
        {customers.isPending && <p className="text-sm text-muted">{tCommon('loading')}</p>}
        {customers.data?.items.length === 0 && (
          <p className="px-1 py-2 text-sm text-muted">
            {q || branchId ? t('noMatch') : t('empty')}
          </p>
        )}

        <ul className="space-y-2.5">
          {customers.data?.items.map((c) => (
            <li key={c.id}>
              <Link
                href={`/customers/${c.id}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-line px-4 py-3 hover:border-ink"
              >
                <div className="min-w-0">
                  <p className="truncate font-bold" dir="auto">
                    {c.name}
                  </p>
                  <p className="text-sm text-soft-ink sm:truncate">
                    <span dir="ltr">{c.phone ?? c.email}</span> ·{' '}
                    {c.plates.length > 0 ? (
                      <span dir="ltr">
                        {c.plates.map((p) => p.replaceAll(' ', '\u00a0')).join(', ')}
                      </span>
                    ) : (
                      t('noCar')
                    )}
                  </p>
                </div>
                <div className="flex max-w-[45%] shrink-0 flex-wrap items-center justify-end gap-2 text-end">
                  {/* only for people of all branches (flow.md 1.1) */}
                  {c.branches.length > 0 && (
                    <span className="text-xs text-muted">
                      {c.branches.map((b) => b.name).join(', ')}
                    </span>
                  )}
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
