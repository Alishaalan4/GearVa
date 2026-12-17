'use client';

import type { BusinessView } from '@gearva/contracts';
import { useFormatter, useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { useMoney } from '@/lib/format';

/**
 * Revenue per day or month: one bar per step, with a readout of the step under the pointer
 * (or focus). The same numbers are in the table under it, so nothing needs a hover.
 */
export function RevenueChart({ series }: { series: BusinessView['series'] }) {
  const t = useTranslations('business');
  const format = useFormatter();
  const money = useMoney();
  const [active, setActive] = useState<number | null>(null);
  const daily = series[0]?.key.length === 10;
  const max = Math.max(1, ...series.map((s) => s.revenueCents));
  const at = (key: string) => new Date(`${daily ? key : `${key}-15`}T12:00:00Z`);
  const label = (key: string) =>
    format.dateTime(at(key), {
      ...(daily ? { day: 'numeric', month: 'short' } : { month: 'long' }),
      year: 'numeric',
      timeZone: 'UTC',
    });
  const tick = (key: string) =>
    format.dateTime(at(key), {
      ...(daily ? { day: 'numeric' } : { month: 'short' }),
      timeZone: 'UTC',
    });
  // Every step up to 12; more than that, about ten evenly spaced ones.
  const every = series.length <= 12 ? 1 : Math.ceil(series.length / 10);
  const shown = active === null ? null : series[active];
  const rows = series.filter((s) => s.payments || s.newGarages).reverse();

  return (
    <div>
      <p className="mb-3 min-h-4 text-xs text-muted" aria-live="polite">
        {shown ? (
          <>
            <span className="font-semibold text-ink">{label(shown.key)}</span>
            {' · '}
            <span className="font-semibold text-ink">{money(shown.revenueCents)}</span>
            {' · '}
            {t('paymentCount', { count: shown.payments })}
            {' · '}
            {t('newGarageCount', { count: shown.newGarages })}
          </>
        ) : (
          t('chartHint')
        )}
      </p>
      <div className="flex gap-2">
        <div className="flex h-52 flex-col xl:h-72 justify-between text-end text-[10px] text-muted tabular-nums">
          <span>{max > 1 && money(max)}</span>
          <span>{max > 1 && money(Math.round(max / 2))}</span>
          <span>{money(0)}</span>
        </div>
        <div className="relative min-w-0 flex-1">
          <div className="pointer-events-none absolute inset-x-0 top-1.5 border-t border-dashed border-line" />
          <div className="pointer-events-none absolute inset-x-0 top-[calc((100%-1.3rem)/2)] border-t border-dashed border-line" />
          <div
            className="relative flex h-52 items-end xl:h-72 gap-0.5 border-b border-line pt-1.5"
            onMouseLeave={() => setActive(null)}
          >
            {series.map((s, i) => (
              <button
                key={s.key}
                type="button"
                className={`flex h-full min-w-0 flex-1 items-end justify-center rounded-t-md ${
                  active === i ? 'bg-soft' : ''
                }`}
                aria-label={`${label(s.key)}: ${money(s.revenueCents)}, ${t('paymentCount', { count: s.payments })}`}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
              >
                <span
                  className="w-3/4 max-w-9 rounded-t bg-chart-1"
                  style={{
                    height: s.revenueCents ? `${Math.max(1, (s.revenueCents / max) * 100)}%` : 0,
                  }}
                />
              </button>
            ))}
          </div>
          <div className="mt-1.5 flex gap-0.5 text-[10px] text-muted" aria-hidden>
            {series.map((s, i) => (
              <span key={s.key} className="min-w-0 flex-1 whitespace-nowrap text-center">
                {i % every === 0 && (
                  // On a phone every second label, so long month names do not touch.
                  <span className={(i / every) % 2 ? 'max-sm:hidden' : ''}>{tick(s.key)}</span>
                )}
              </span>
            ))}
          </div>
        </div>
      </div>
      {rows.length > 0 && (
        <details className="mt-4 text-xs">
          <summary className="cursor-pointer text-muted hover:text-ink">{t('showNumbers')}</summary>
          <table className="mt-2 w-full">
            <thead>
              <tr className="border-b border-line text-muted">
                <th className="py-1.5 text-start font-medium">{t('columns.when')}</th>
                <th className="py-1.5 text-end font-medium">{t('revenue')}</th>
                <th className="py-1.5 text-end font-medium">{t('payments')}</th>
                <th className="py-1.5 text-end font-medium">{t('newGarages')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line tabular-nums">
              {rows.map((s) => (
                <tr key={s.key}>
                  <td className="py-1.5">{label(s.key)}</td>
                  <td className="py-1.5 text-end">{money(s.revenueCents)}</td>
                  <td className="py-1.5 text-end">{format.number(s.payments)}</td>
                  <td className="py-1.5 text-end">{format.number(s.newGarages)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}

/** Amounts as bars of one colour; names and values stay in ink, in their own columns. */
export function BarList({
  rows,
  empty,
}: {
  rows: { key: string; name: ReactNode; amount: number; value: string; note?: string }[];
  empty: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.amount));
  if (rows.every((r) => r.amount === 0)) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="space-y-3.5">
      {rows.map((r) => (
        <li key={r.key} className="text-sm">
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate">{r.name}</span>
            <span className="shrink-0 tabular-nums">
              {r.note && <span className="text-xs text-muted">{r.note} · </span>}
              <span className="font-semibold">{r.value}</span>
            </span>
          </div>
          <div className="mt-1.5 h-2 rounded-full bg-soft">
            {r.amount > 0 && (
              <div
                className="h-full rounded-full bg-chart-1"
                style={{ width: `${Math.max(1.5, (r.amount / max) * 100)}%` }}
              />
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
