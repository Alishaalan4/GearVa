'use client';

import { Select } from '@gearva/ui';
import { useTranslations } from 'next-intl';

/** The pages to offer: the first, the last, and the ones around this one; 0 is a gap. */
export function pagesToShow(page: number, pages: number): number[] {
  const near = [1, page - 1, page, page + 1, pages].filter((n) => n >= 1 && n <= pages);
  const shown = [...new Set(near)].sort((a, b) => a - b);
  return shown.flatMap((n, i) => {
    const before = shown[i - 1];
    if (before === undefined || n === before + 1) return [n];
    return n === before + 2 ? [before + 1, n] : [0, n];
  });
}

const BUTTON =
  'grid h-9 min-w-9 place-items-center rounded-[10px] border px-2.5 text-sm font-semibold transition disabled:opacity-40';

/** The foot of a table (step 7.30): what is shown, rows per page, and the page numbers. */
export function TablePager({
  page,
  total,
  pageSize,
  pageSizes,
  onPage,
  onPageSize,
}: {
  page: number;
  total: number;
  pageSize: number;
  pageSizes: number[];
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}) {
  const t = useTranslations('common');
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const step = (to: number, label: string) => (
    <button
      type="button"
      className={`${BUTTON} border-line hover:border-ink`}
      disabled={to < 1 || to > pages}
      onClick={() => onPage(to)}
    >
      {label}
    </button>
  );
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-sm text-muted lg:px-5">
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2">
          <span>{t('perPage')}</span>
          <span className="w-20">
            <Select value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))}>
              {pageSizes.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </span>
        </label>
        <span>
          {t('range', {
            from: Math.min(total, (page - 1) * pageSize + 1),
            to: Math.min(total, page * pageSize),
            total,
          })}
        </span>
      </div>
      {pages > 1 && (
        <nav aria-label={t('pages')} className="flex flex-wrap items-center gap-1.5">
          {step(page - 1, t('previous'))}
          {pagesToShow(page, pages).map((n, i) =>
            n === 0 ? (
              <span key={`gap-${i}`} className="px-1">
                …
              </span>
            ) : (
              <button
                key={n}
                type="button"
                aria-current={n === page ? 'page' : undefined}
                className={`${BUTTON} ${n === page ? 'border-brand bg-brand text-on-brand' : 'border-line hover:border-ink'}`}
                onClick={() => onPage(n)}
              >
                {n}
              </button>
            ),
          )}
          {step(page + 1, t('next'))}
        </nav>
      )}
    </div>
  );
}
