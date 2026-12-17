import { Injectable } from '@nestjs/common';
import {
  type BusinessPayment,
  type BusinessPaymentsQuery,
  type BusinessQuery,
  type BusinessView,
  GARAGE_STATUSES,
  type GarageStatus,
  type Paginated,
  SUBSCRIPTION_PAYMENT_METHODS,
  type SubscriptionPaymentMethod,
} from '@gearva/contracts';
import type { Prisma } from '@gearva/database';
import { PlatformDb } from '../../common/db/platform-db';
import { paginated, toSkipTake } from '../../common/pagination';

const DAY = 24 * 60 * 60 * 1000;
/** Up to this many days the chart has one step per day, then one per month. */
const DAILY_MAX = 62;
const TOP_GARAGES = 8;
const ENDING_SOON_DAYS = 30;

const day = (at: Date) => at.toISOString().slice(0, 10);
const start = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
const addDays = (ymd: string, days: number) => day(new Date(start(ymd).getTime() + days * DAY));

interface Period {
  from: string;
  to: string;
}

/**
 * The business view (flow.md 11.5): Gearva's own subscription payments and how many garages
 * it has, read with the platform role. Nothing here comes from a garage's customers. Days
 * are UTC days, as payments are recorded (flow.md 11.1).
 */
@Injectable()
export class AdminBusinessService {
  constructor(private readonly platformDb: PlatformDb) {}

  async view(query: BusinessQuery, now = new Date()): Promise<BusinessView> {
    const db = this.platformDb.client;
    const period = periodOf(query, now);
    const length = (start(period.to).getTime() - start(period.from).getTime()) / DAY + 1;
    const before = { from: addDays(period.from, -length), to: addDays(period.from, -1) };
    const garageWhere = { deletedAt: null, ...garageFilter(query) };

    const payments = await db.subscriptionPayment.findMany({
      where: paymentWhere(query, period),
      select: {
        id: true,
        amountCents: true,
        paidAt: true,
        method: true,
        garage: { select: { id: true, name: true, status: true } },
      },
    });
    const firstIds = await this.firstPaymentIds(payments.map((p) => p.garage.id));
    const previous = await db.subscriptionPayment.aggregate({
      where: paymentWhere(query, before),
      _sum: { amountCents: true },
      _count: { _all: true },
    });
    const created = await db.garage.findMany({
      where: { ...garageWhere, createdAt: within(period) },
      select: { createdAt: true },
    });
    const createdBefore = await db.garage.count({
      where: { ...garageWhere, createdAt: within(before) },
    });
    const lostGarages = await db.garage.count({
      where: {
        AND: [
          garageWhere,
          { status: 'EXPIRED' },
          { OR: [{ expiresAt: within(period) }, { expiresAt: null, trialEndsAt: within(period) }] },
        ],
      },
    });

    const series = steps(period, length);
    const byKey = new Map(series.map((s) => [s.key, s]));
    const keyLength = series[0]?.key.length ?? 7;
    const byMethod = Object.fromEntries(
      SUBSCRIPTION_PAYMENT_METHODS.map((m) => [m, { revenueCents: 0, payments: 0 }]),
    ) as BusinessView['byMethod'];
    const garages = new Map<string, BusinessView['topGarages'][number]>();
    let revenueCents = 0;
    for (const p of payments) {
      const garage = garages.get(p.garage.id) ?? { ...p.garage, revenueCents: 0, payments: 0 };
      garages.set(garage.id, garage);
      revenueCents += p.amountCents;
      for (const sum of [
        garage,
        byMethod[p.method as SubscriptionPaymentMethod],
        byKey.get(day(p.paidAt).slice(0, keyLength)),
      ]) {
        if (!sum) continue;
        sum.revenueCents += p.amountCents;
        sum.payments += 1;
      }
    }
    for (const g of created) {
      const step = byKey.get(day(g.createdAt).slice(0, keyLength));
      if (step) step.newGarages += 1;
    }
    const firstPayments = payments.filter((p) => firstIds.has(p.id)).length;

    return {
      ...period,
      totals: {
        revenueCents,
        payments: payments.length,
        payingGarages: garages.size,
        firstPayments,
        renewals: payments.length - firstPayments,
        newGarages: created.length,
        lostGarages,
      },
      previous: {
        ...before,
        revenueCents: previous._sum.amountCents ?? 0,
        payments: previous._count._all,
        newGarages: createdBefore,
      },
      series,
      byMethod,
      topGarages: [...garages.values()]
        .sort((a, b) => b.revenueCents - a.revenueCents || a.name.localeCompare(b.name))
        .slice(0, TOP_GARAGES),
      now: await this.today(now),
    };
  }

  /** The payments behind the totals: who, how much, how, for which period, recorded by whom. */
  async payments(
    query: BusinessPaymentsQuery,
    now = new Date(),
  ): Promise<Paginated<BusinessPayment>> {
    const db = this.platformDb.client;
    const where = paymentWhere(query, periodOf(query, now));
    const rows = await db.subscriptionPayment.findMany({
      where,
      include: {
        garage: { select: { id: true, name: true, status: true } },
        recordedBy: { select: { name: true } },
      },
      orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      ...toSkipTake(query),
    });
    const total = await db.subscriptionPayment.count({ where });
    const firstIds = await this.firstPaymentIds(rows.map((p) => p.garageId));
    return paginated(
      rows.map((p) => ({
        id: p.id,
        garage: p.garage,
        amountCents: p.amountCents,
        method: p.method as SubscriptionPaymentMethod,
        paidOn: day(p.paidAt),
        periodStart: day(p.periodStart),
        newExpiryDate: day(p.newExpiryDate),
        extraBranches: p.extraBranches,
        note: p.note,
        recordedBy: p.recordedBy.name,
        isFirst: firstIds.has(p.id),
      })),
      total,
      query,
    );
  }

  /** The id of each of these garages' very first payment. */
  private async firstPaymentIds(garageIds: string[]): Promise<Set<string>> {
    const rows = await this.platformDb.client.subscriptionPayment.findMany({
      where: { garageId: { in: [...new Set(garageIds)] } },
      orderBy: [{ garageId: 'asc' }, { paidAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      distinct: ['garageId'],
      select: { id: true },
    });
    return new Set(rows.map((r) => r.id));
  }

  /** Every garage today, whatever the filters. */
  private async today(now: Date): Promise<BusinessView['now']> {
    const db = this.platformDb.client;
    const statuses = await db.garage.groupBy({
      by: ['status', 'isPaid'],
      where: { deletedAt: null },
      _count: { _all: true },
    });
    const endingSoon = await db.garage.count({
      where: {
        deletedAt: null,
        status: 'ACTIVE',
        isPaid: true,
        expiresAt: { gte: now, lte: new Date(now.getTime() + ENDING_SOON_DAYS * DAY) },
      },
    });
    const all = await db.subscriptionPayment.aggregate({
      _sum: { amountCents: true },
      _count: { _all: true },
    });
    const byStatus = Object.fromEntries(GARAGE_STATUSES.map((s) => [s, 0])) as Record<
      GarageStatus,
      number
    >;
    let paid = 0;
    let unpaid = 0;
    for (const s of statuses) {
      byStatus[s.status] += s._count._all;
      if (s.isPaid) paid += s._count._all;
      else unpaid += s._count._all;
    }
    return {
      byStatus,
      paid,
      unpaid,
      endingSoon,
      allTime: { revenueCents: all._sum.amountCents ?? 0, payments: all._count._all },
    };
  }
}

/** The asked period, or the last 12 calendar months up to today. */
function periodOf(query: BusinessQuery, now: Date): Period {
  if (query.from && query.to) return { from: query.from, to: query.to };
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
  return { from: day(first), to: day(now) };
}

function within(period: Period): Prisma.DateTimeFilter {
  return { gte: start(period.from), lt: start(addDays(period.to, 1)) };
}

function garageFilter(query: BusinessQuery): Prisma.GarageWhereInput {
  return {
    ...(query.status ? { status: query.status } : {}),
    ...(query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {}),
  };
}

function paymentWhere(query: BusinessQuery, period: Period): Prisma.SubscriptionPaymentWhereInput {
  return {
    paidAt: within(period),
    ...(query.method ? { method: query.method } : {}),
    garage: garageFilter(query),
  };
}

/** Empty chart steps of the period: days, or months when it is long. */
function steps(period: Period, length: number): BusinessView['series'] {
  const keys: string[] = [];
  if (length <= DAILY_MAX) {
    for (let i = 0; i < length; i++) keys.push(addDays(period.from, i));
  } else {
    const at = start(`${period.from.slice(0, 7)}-01`);
    for (; day(at) <= period.to; at.setUTCMonth(at.getUTCMonth() + 1)) {
      keys.push(day(at).slice(0, 7));
    }
  }
  return keys.map((key) => ({ key, revenueCents: 0, payments: 0, newGarages: 0 }));
}
