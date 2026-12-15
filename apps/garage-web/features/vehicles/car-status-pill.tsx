'use client';

import type { CarStatus } from '@gearva/contracts';
import { Pill } from '@gearva/ui';
import { useTranslations } from 'next-intl';

const TONE = { OVERDUE: 'bad', SOON: 'brand', OK: 'ok', NONE: 'soft' } as const;

/** Step 7.12: Overdue, Due soon, OK, or No reminder (flow.md 3.3). */
export function CarStatusPill({ status }: { status: CarStatus }) {
  const t = useTranslations('carStatus');
  return <Pill tone={TONE[status]}>{t(status)}</Pill>;
}
