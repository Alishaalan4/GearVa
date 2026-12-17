import { Injectable } from '@nestjs/common';
import {
  type ExpiringGarages,
  type ExpiringQuery,
  type FailedMessage,
  type FailuresQuery,
  type GarageUsage,
  type MonitoredGarage,
  type Paginated,
  type UsageQuery,
} from '@gearva/contracts';
import type { Garage, Prisma } from '@gearva/database';
import { PlatformDb } from '../../common/db/platform-db';
import { paginated, toSkipTake } from '../../common/pagination';

const DAY = 24 * 60 * 60 * 1000;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
/** The first instant of the UTC month of `at`. */
const utcMonthStart = (at: Date) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));

/**
 * Admin monitoring (flow.md 11.2). Everything here is a count or a garage's account data,
 * read with the platform role: the admin never sees a garage's customers, cars or message
 * recipients (flow.md 12), so no access log is needed.
 */
@Injectable()
export class AdminMonitoringService {
  constructor(private readonly platformDb: PlatformDb) {}

  /** flow.md 11.2: paid periods ending within `paidDays`, trials within `trialDays`. */
  async expiring(query: ExpiringQuery, now = new Date()): Promise<ExpiringGarages> {
    const db = this.platformDb.client;
    const [paid, trials] = [
      await db.garage.findMany({
        where: {
          deletedAt: null,
          status: 'ACTIVE',
          isPaid: true,
          expiresAt: { gte: now, lte: new Date(now.getTime() + query.paidDays * DAY) },
        },
        orderBy: { expiresAt: 'asc' },
      }),
      await db.garage.findMany({
        where: {
          deletedAt: null,
          status: 'TRIAL',
          isPaid: false,
          trialEndsAt: { gte: now, lte: new Date(now.getTime() + query.trialDays * DAY) },
        },
        orderBy: { trialEndsAt: 'asc' },
      }),
    ];
    const usage = await this.usageOf(
      [...paid, ...trials].map((g) => g.id),
      now,
    );
    return {
      paid: paid.map((g) => this.monitored(g, usage)),
      trials: trials.map((g) => this.monitored(g, usage)),
    };
  }

  /**
   * flow.md 11.2: every garage with its counts, newest first. `inactiveDays` keeps the
   * garages where nobody signed in and no visit was recorded for that many days.
   */
  async usage(query: UsageQuery, now = new Date()): Promise<Paginated<MonitoredGarage>> {
    const db = this.platformDb.client;
    const where: Prisma.GarageWhereInput = {
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
      ...(query.paid ? { isPaid: query.paid === 'true' } : {}),
      ...(query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {}),
    };
    if (query.inactiveDays) {
      const cutoff = new Date(now.getTime() - query.inactiveDays * DAY);
      where.AND = [
        { OR: [{ lastLoginAt: null }, { lastLoginAt: { lt: cutoff } }] },
        { visits: { none: { openedAt: { gte: cutoff } } } },
      ];
    }
    const garages = await db.garage.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...toSkipTake(query),
    });
    const total = await db.garage.count({ where });
    const usage = await this.usageOf(
      garages.map((g) => g.id),
      now,
    );
    return paginated(
      garages.map((g) => this.monitored(g, usage)),
      total,
      query,
    );
  }

  /** flow.md 11.2: which messages failed and why; never to whom or what they said. */
  async failures(query: FailuresQuery): Promise<Paginated<FailedMessage>> {
    const db = this.platformDb.client;
    const where: Prisma.NotificationWhereInput = {
      status: 'FAILED',
      ...(query.garageId ? { garageId: query.garageId } : {}),
    };
    const rows = await db.notification.findMany({
      where,
      select: {
        id: true,
        type: true,
        channel: true,
        error: true,
        createdAt: true,
        garage: { select: { id: true, name: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...toSkipTake(query),
    });
    const total = await db.notification.count({ where });
    return paginated(
      rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      total,
      query,
    );
  }

  private monitored(g: Garage, usage: Map<string, GarageUsage & { branches: number }>) {
    const { branches, ...counts } = usage.get(g.id) ?? emptyUsage(g);
    return {
      id: g.id,
      name: g.name,
      status: g.status,
      isPaid: g.isPaid,
      trialEndsAt: iso(g.trialEndsAt),
      expiresAt: iso(g.expiresAt),
      branchCount: branches,
      usage: counts,
    } satisfies MonitoredGarage;
  }

  /** The counts of these garages, in a few grouped queries (not one per garage). */
  private async usageOf(
    ids: string[],
    now: Date,
  ): Promise<Map<string, GarageUsage & { branches: number }>> {
    const result = new Map<string, GarageUsage & { branches: number }>();
    if (ids.length === 0) return result;
    const db = this.platformDb.client;
    const month = utcMonthStart(now);
    const inIds = { garageId: { in: ids } };

    const garages = await db.garage.findMany({
      where: { id: { in: ids } },
      select: { id: true, lastLoginAt: true },
    });
    const branches = await db.branch.groupBy({
      by: ['garageId'],
      where: { ...inIds, isActive: true },
      _count: { _all: true },
    });
    const customers = await db.garageCustomer.groupBy({
      by: ['garageId'],
      where: { ...inIds, deletedAt: null },
      _count: { _all: true },
    });
    const vehicles = await db.vehicle.groupBy({
      by: ['garageId'],
      where: { ...inIds, deletedAt: null },
      _count: { _all: true },
    });
    const invoices = await db.invoice.groupBy({
      by: ['garageId'],
      where: { ...inIds, issuedAt: { gte: month }, status: { not: 'CANCELLED' } },
      _count: { _all: true },
    });
    const messages = await db.notification.groupBy({
      by: ['garageId', 'channel', 'status'],
      where: { ...inIds, createdAt: { gte: month }, channel: { in: ['EMAIL', 'WHATSAPP'] } },
      _count: { _all: true },
    });
    const visits = await db.visit.groupBy({
      by: ['garageId'],
      where: inIds,
      _max: { openedAt: true },
    });

    const count = (rows: { garageId: string; _count: { _all: number } }[], id: string) =>
      rows.find((r) => r.garageId === id)?._count._all ?? 0;
    const message = (id: string, channel: string, status: string) =>
      messages.find((m) => m.garageId === id && m.channel === channel && m.status === status)
        ?._count._all ?? 0;
    for (const g of garages) {
      result.set(g.id, {
        branches: count(branches, g.id),
        customers: count(customers, g.id),
        vehicles: count(vehicles, g.id),
        invoicesThisMonth: count(invoices, g.id),
        emailsSent: message(g.id, 'EMAIL', 'SENT'),
        emailsFailed: message(g.id, 'EMAIL', 'FAILED'),
        whatsappSent: message(g.id, 'WHATSAPP', 'SENT'),
        lastLoginAt: iso(g.lastLoginAt),
        lastVisitAt: iso(visits.find((v) => v.garageId === g.id)?._max.openedAt),
      });
    }
    return result;
  }
}

function emptyUsage(g: Garage): GarageUsage & { branches: number } {
  return {
    branches: 0,
    customers: 0,
    vehicles: 0,
    invoicesThisMonth: 0,
    emailsSent: 0,
    emailsFailed: 0,
    whatsappSent: 0,
    lastLoginAt: iso(g.lastLoginAt),
    lastVisitAt: null,
  };
}
