import {
  REMINDER_LEAD_KM,
  type CarStatus,
  estimateCurrentKm,
  localDate,
  nextServiceStatus,
} from '@gearva/contracts';
import type { TenantTx } from '@gearva/database';
import { fromDbDate } from '../maintenance/records.service';

/** Worst first: a car shows the most urgent of its reminders. */
const ORDER: Record<CarStatus, number> = { OVERDUE: 0, SOON: 1, OK: 2, NONE: 3 };

/** The most urgent of several statuses (a customer's cars); NONE for none. */
export function worstStatus(statuses: CarStatus[]): CarStatus {
  return statuses.reduce<CarStatus>((w, s) => (ORDER[s] < ORDER[w] ? s : w), 'NONE');
}

export interface CarForStatus {
  id: string;
  currentKm: number;
  lastOdometerAt: Date | null;
  avgDailyKm: { toString(): string } | number | null;
}

/**
 * Step 7.12 (flow.md 3.3): each car's status for the garage screens, by the same rule as
 * the reminder scan and the owner app (nextServiceStatus, flow.md 9.1): the car's
 * estimated km (flow.md 5.2) against each open service or recommended reminder, with the
 * garage's lead km and days. A warranty end is not a service, so it does not count.
 * With a `branchId`, only services done at that branch count (flow.md 1.1).
 */
export async function carStatuses(
  tx: TenantTx,
  garageId: string,
  cars: CarForStatus[],
  systemDailyKm: number,
  branchId: string | null,
  now = new Date(),
): Promise<Map<string, CarStatus>> {
  const statuses = new Map<string, CarStatus>(cars.map((c) => [c.id, 'NONE']));
  if (cars.length === 0) return statuses;

  const [garage, settings, reminders] = await Promise.all([
    tx.garage.findUniqueOrThrow({ where: { id: garageId }, select: { timezone: true } }),
    tx.garageSettings.findUnique({ where: { garageId } }),
    tx.reminder.findMany({
      where: {
        garageId,
        vehicleId: { in: cars.map((c) => c.id) },
        status: { in: ['ACTIVE', 'SENT'] },
        kind: { in: ['SERVICE_DUE', 'RECOMMENDED_NEXT'] },
        ...(branchId ? { sourceRecord: { branchId } } : {}),
      },
      select: { vehicleId: true, kind: true, nextDueKm: true, nextDueDate: true },
    }),
  ]);
  const today = localDate(now, garage.timezone);
  const byId = new Map(cars.map((c) => [c.id, c]));

  for (const r of reminders) {
    const car = byId.get(r.vehicleId);
    if (!car) continue;
    const status = nextServiceStatus(
      { kind: r.kind, nextDueKm: r.nextDueKm, nextDueDate: fromDbDate(r.nextDueDate) },
      {
        estimatedKm: estimateCurrentKm({
          currentKm: car.currentKm,
          lastOdometerAt: car.lastOdometerAt,
          avgDailyKm: car.avgDailyKm === null ? null : Number(car.avgDailyKm),
          garageDefaultDailyKm: settings?.defaultDailyKm,
          systemDefaultDailyKm: systemDailyKm,
          now,
        }),
        today,
        leadKm: REMINDER_LEAD_KM,
        leadDays: settings?.reminderLeadDays ?? 7,
      },
    );
    const current = statuses.get(car.id) ?? 'NONE';
    if (ORDER[status] < ORDER[current]) statuses.set(car.id, status);
  }
  return statuses;
}
