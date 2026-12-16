'use client';

import type { CustomerListItem, Paginated } from '@gearva/contracts';
import { buttonClass, Input, Select } from '@gearva/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ApiErrorAlert } from '@/components/api-error';
import { TablePager } from '@/components/table-pager';
import { useStaff } from '@/features/auth/use-staff';
import { useBranches } from '@/features/branches/use-branches';
import { CarStatusPill } from '@/features/vehicles/car-status-pill';
import { Link } from '@/i18n/navigation';
import { api } from '@/lib/api';
import { useDistance } from '@/lib/format';
import { useDebouncedValue } from '@/lib/use-debounced-value';

const PAGE_SIZES = [10, 20, 50];
/** A customer with more cars shows these first, then "+2 more" (opens their file). */
const CARS_SHOWN = 3;

/** Only digits, spaces and + - ( ) . : probably a phone, carried to "add customer". */
const looksLikePhone = (q: string) => /^[\d\s+\-().]{6,}$/.test(q);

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

/** The first letters of the first two words: "Ali Haddad" is AH. */
function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => [...word][0] ?? '')
    .join('')
    .toUpperCase();
}

/**
 * The start page (step 7.30, flow.md 3.3; it was "Search" and "Customers"): every customer
 * with their cars, and one box that finds a name, phone, email, plate or car. A car opens
 * its page, where a service starts; the rest of the row opens the customer. A table on a
 * computer, cards on a phone. Every role; paginated and never exported (README 5.4).
 * The search and the page stay in the address, so the browser's Back returns to them.
 */
export function CustomerList() {
  const t = useTranslations('customerList');
  const tCommon = useTranslations('common');
  const { data: me } = useStaff();
  const start = useSearchParams();
  const [text, setText] = useState(start.get('q') ?? '');
  const q = useDebouncedValue(text.trim());
  const [branchId, setBranchId] = useState(start.get('branch') ?? '');
  const [page, setPage] = useState(Math.max(1, Number(start.get('page')) || 1));
  const [pageSize, setPageSize] = useState(
    PAGE_SIZES.find((n) => String(n) === start.get('size')) ?? 10,
  );

  useEffect(() => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (branchId) params.set('branch', branchId);
    if (page > 1) params.set('page', String(page));
    if (pageSize !== 10) params.set('size', String(pageSize));
    const query = params.toString();
    window.history.replaceState(null, '', query ? `?${query}` : window.location.pathname);
  }, [q, branchId, page, pageSize]);

  const customers = useQuery({
    queryKey: ['customers', q, branchId, page, pageSize],
    queryFn: () =>
      api<Paginated<CustomerListItem>>(
        `/v1/customers?page=${page}&pageSize=${pageSize}${q ? `&q=${encodeURIComponent(q)}` : ''}${branchId ? `&branchId=${branchId}` : ''}`,
      ),
    placeholderData: keepPreviousData,
  });
  const items = customers.data?.items ?? [];
  // only for people of all branches (flow.md 1.1)
  const showBranches = items.some((c) => c.branches.length > 0);

  const newCustomerHref = looksLikePhone(text.trim())
    ? { pathname: '/customers/new', query: { phone: text.trim() } }
    : '/customers/new';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-extrabold">{t('title')}</h1>
          <p className="text-sm text-muted">
            {customers.data ? t('total', { count: customers.data.total }) : tCommon('loading')}
          </p>
        </div>
        <Link href={newCustomerHref} className={buttonClass()}>
          {t('add')}
        </Link>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row">
        <Input
          type="search"
          autoFocus
          enterKeyHint="search"
          maxLength={60}
          className="py-3 text-base"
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

      {customers.data && (
        <div className="overflow-hidden rounded-2xl border border-line bg-card">
          {items.length === 0 ? (
            <p className="px-5 py-10 text-center text-sm text-muted">
              {q || branchId ? t('noMatch') : t('empty')}
            </p>
          ) : (
            <table className="w-full text-start max-lg:block">
              <thead className="border-b border-line bg-soft/50 max-lg:hidden">
                <tr className="text-xs font-semibold text-muted">
                  <th scope="col" className="w-[25%] px-5 py-3 text-start">
                    {t('customer')}
                  </th>
                  <th scope="col" className="w-[21%] px-3 py-3 text-start">
                    {t('contact')}
                  </th>
                  <th scope="col" className="px-3 py-3 text-start">
                    {t('cars')}
                  </th>
                  {showBranches && (
                    <th scope="col" className="w-[13%] px-5 py-3 text-start">
                      {t('branch')}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody
                className={`divide-y divide-line transition-opacity max-lg:block ${customers.isPlaceholderData ? 'opacity-60' : ''}`}
              >
                {items.map((c) => (
                  <CustomerRow key={c.id} customer={c} showBranches={showBranches} />
                ))}
              </tbody>
            </table>
          )}
          {customers.data.total > 0 && (
            <TablePager
              page={page}
              total={customers.data.total}
              pageSize={pageSize}
              pageSizes={PAGE_SIZES}
              onPage={setPage}
              onPageSize={(size) => {
                setPageSize(size);
                setPage(1);
              }}
            />
          )}
        </div>
      )}
    </div>
  );
}

function CustomerRow({
  customer: c,
  showBranches,
}: {
  customer: CustomerListItem;
  showBranches: boolean;
}) {
  const t = useTranslations('customerList');
  const distance = useDistance();
  const more = c.cars.length - CARS_SHOWN;

  return (
    // The name's link covers the whole row; the cars sit above it with their own links.
    <tr className="relative align-middle transition-colors hover:bg-soft/40 max-lg:block max-lg:space-y-3 max-lg:px-4 max-lg:py-4">
      <td className="max-lg:block lg:px-5 lg:py-4">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="grid size-10 shrink-0 place-items-center rounded-full bg-tint text-sm font-extrabold text-brand-ink"
          >
            {initials(c.name)}
          </span>
          <div className="min-w-0">
            <Link
              href={`/customers/${c.id}`}
              className="font-bold [overflow-wrap:anywhere] after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-brand"
            >
              <bdi>{c.name}</bdi>
            </Link>
            <Contact customer={c} className="lg:hidden" />
          </div>
        </div>
      </td>
      <td className="max-lg:hidden lg:px-3 lg:py-4">
        <Contact customer={c} />
      </td>
      <td className="max-lg:block lg:px-3 lg:py-3">
        {c.cars.length === 0 && <span className="text-sm text-muted">{t('noCar')}</span>}
        <ul className="space-y-1.5">
          {c.cars.slice(0, CARS_SHOWN).map((v) => (
            <li key={v.id}>
              <Link
                href={`/vehicles/${v.id}`}
                className="relative z-10 flex items-center justify-between gap-3 rounded-xl border border-line bg-page/60 px-3 py-2 transition-colors hover:border-brand"
              >
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <bdi
                      dir="ltr"
                      className="whitespace-nowrap rounded-md border border-line bg-field px-2 py-0.5 font-mono text-sm font-bold"
                    >
                      {v.plate}
                    </bdi>
                    <bdi className="text-sm font-semibold [overflow-wrap:anywhere]">
                      {v.make} {v.model}
                      {v.year ? ` ${v.year}` : ''}
                    </bdi>
                  </span>
                  <span className="mt-0.5 block text-xs text-muted">
                    {distance(v.currentKm, v.distanceUnit)}
                  </span>
                </span>
                <span className="shrink-0">
                  <CarStatusPill status={v.status} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {more > 0 && (
          <p className="mt-1.5 text-xs font-semibold text-muted">
            {t('moreCars', { count: more })}
          </p>
        )}
      </td>
      {showBranches && (
        <td className="max-lg:block lg:px-5 lg:py-4">
          <div className="flex flex-wrap gap-1.5">
            {c.branches.map((b) => (
              <span
                key={b.id}
                className="rounded-full bg-soft px-2.5 py-0.5 text-xs font-semibold text-soft-ink"
              >
                {b.name}
              </span>
            ))}
          </div>
        </td>
      )}
    </tr>
  );
}

function Contact({
  customer: c,
  className = '',
}: {
  customer: CustomerListItem;
  className?: string;
}) {
  return (
    <div className={`text-sm ${className}`}>
      {c.phone && (
        <p className="text-soft-ink" dir="ltr">
          {c.phone}
        </p>
      )}
      {c.email && (
        <p className="text-muted [overflow-wrap:anywhere]" dir="ltr">
          {c.email}
        </p>
      )}
    </div>
  );
}
