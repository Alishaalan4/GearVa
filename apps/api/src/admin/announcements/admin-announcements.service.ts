import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  type AnnouncementDetail,
  type AnnouncementItem,
  type CreateAnnouncementInput,
  ERROR_CODES,
  type Paginated,
  type PaginationQuery,
} from '@gearva/contracts';
import type { Announcement, Notification, Prisma } from '@gearva/database';
import { RequestContext } from '../../common/context/request-context';
import { PlatformDb } from '../../common/db/platform-db';
import { AppException } from '../../common/errors/app-exception';
import { paginated, toSkipTake } from '../../common/pagination';
import { NotificationsService } from '../../notifications/notifications.service';
import { announcementWhatsapp } from '../../notifications/templates/announcement';
import { requireSuperAdmin } from '../admin-roles';
import { ADMIN_TIME_ZONE, nextDay, zonedDayStart } from '../admin-time';

function notFound(): AppException {
  return new AppException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Message not found');
}

type AnnouncementRow = Announcement & {
  sentBy: { id: string; name: string };
  _count: { garages: number; dismissals: number };
};

type Counts = Pick<AnnouncementItem, 'emails' | 'whatsapp'>;

/**
 * Messages from Gearva to garages (flow.md 11.9, step 5.10), super admins only. A message
 * goes to every garage with the chosen statuses, or to hand-picked garages. Each garage
 * gets a banner in garage-web that every staff member sees until they close it (or until
 * `showUntil`), and, if asked, an email to each active garage owner. The emails are
 * ordinary notification rows of that garage (type ANNOUNCEMENT), so they show in its
 * notification log and use the same queue, retries and adapters.
 */
@Injectable()
export class AdminAnnouncementsService {
  private readonly logger = new Logger(AdminAnnouncementsService.name);

  constructor(
    private readonly platformDb: PlatformDb,
    private readonly notifications: NotificationsService,
    private readonly context: RequestContext,
  ) {}

  private get db() {
    return this.platformDb.client;
  }

  async create(input: CreateAnnouncementInput): Promise<AnnouncementDetail> {
    const adminId = requireSuperAdmin(this.context);
    // The banner shows through the whole last day (Beirut).
    const showUntil = input.showUntil
      ? zonedDayStart(nextDay(input.showUntil), ADMIN_TIME_ZONE)
      : null;
    if (showUntil && showUntil <= new Date()) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_FAILED,
        'The last day of the banner is already over',
      );
    }

    const audience = input.audience;
    const garages = await this.db.garage.findMany({
      where: {
        deletedAt: null,
        ...(audience.kind === 'STATUS'
          ? { status: { in: audience.statuses } }
          : { id: { in: audience.garageIds } }),
      },
      select: { id: true, name: true },
    });
    if (garages.length === 0) {
      throw new AppException(
        HttpStatus.CONFLICT,
        ERROR_CODES.NO_GARAGES_MATCH,
        'No garage matches this audience',
      );
    }
    const garageName = new Map(garages.map((g) => [g.id, g.name]));
    // Each garage's active owner(s); one may have only a phone (step 7.24).
    const owners = input.sendEmail
      ? await this.db.user.findMany({
          where: {
            garageId: { in: [...garageName.keys()] },
            role: 'OWNER',
            isActive: true,
            email: { not: null },
          },
          select: { id: true, garageId: true, name: true, email: true, locale: true },
        })
      : [];

    const { announcement, queued } = await this.db.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const announcement = await tx.announcement.create({
          data: {
            title: input.title,
            body: input.body,
            showUntil,
            emailSent: input.sendEmail,
            sentById: adminId,
          },
        });
        await tx.announcementGarage.createMany({
          data: garages.map((g) => ({ announcementId: announcement.id, garageId: g.id })),
        });
        if (owners.length === 0) return { announcement, queued: [] as Notification[] };
        await tx.notification.createMany({
          data: owners.map((o) => ({
            garageId: o.garageId,
            userId: o.id,
            channel: 'EMAIL' as const,
            type: 'ANNOUNCEMENT' as const,
            template: 'announcement',
            locale: o.locale === 'ar' ? 'ar' : 'en',
            recipient: o.email,
            payload: {
              name: o.name,
              garageName: garageName.get(o.garageId) ?? '',
              title: input.title,
              body: input.body,
            },
            dedupeKey: `ANNOUNCEMENT:${announcement.id}:${o.id}`,
            refType: 'announcement',
            refId: announcement.id,
            status: 'QUEUED' as const,
          })),
          skipDuplicates: true,
        });
        const queued = await tx.notification.findMany({
          where: { refType: 'announcement', refId: announcement.id },
        });
        return { announcement, queued };
      },
      { timeout: 30_000 },
    );

    // After commit. A Redis failure leaves the rows QUEUED; the retry job picks them up.
    for (const notification of queued) {
      try {
        await this.notifications.dispatch(notification);
      } catch (error) {
        this.logger.error(
          `Could not queue notification ${notification.id}; it stays QUEUED`,
          error as Error,
        );
      }
    }
    return this.get(announcement.id);
  }

  async list(query: PaginationQuery): Promise<Paginated<AnnouncementItem>> {
    requireSuperAdmin(this.context);
    const [rows, total] = await Promise.all([
      this.db.announcement.findMany({
        include: this.include(),
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(query),
      }),
      this.db.announcement.count(),
    ]);
    const counts = await this.counts(rows.map((r) => r.id));
    return paginated(
      rows.map((r) => this.toItem(r, counts)),
      total,
      query,
    );
  }

  async get(id: string): Promise<AnnouncementDetail> {
    requireSuperAdmin(this.context);
    const row = await this.db.announcement.findUnique({
      where: { id },
      include: {
        ...this.include(),
        garages: {
          include: {
            garage: {
              select: {
                id: true,
                name: true,
                status: true,
                phone: true,
                defaultLocale: true,
                users: {
                  where: { role: 'OWNER', isActive: true },
                  select: { name: true, phone: true, locale: true },
                  orderBy: { createdAt: 'asc' },
                  take: 1,
                },
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!row) throw notFound();
    const counts = await this.counts([row.id]);
    const opened = await this.db.notification.findMany({
      where: { refType: 'announcement', refId: row.id, channel: 'WHATSAPP' },
      select: { garageId: true, sentAt: true },
    });
    const openedAt = new Map(opened.map((o) => [o.garageId, o.sentAt]));
    return {
      ...this.toItem(row, counts),
      garageList: row.garages.map(({ garage }) => {
        const owner = garage.users[0];
        return {
          id: garage.id,
          name: garage.name,
          status: garage.status,
          ownerName: owner?.name ?? null,
          whatsapp: {
            phone: (owner?.phone ?? garage.phone).replace(/\D/g, ''),
            text: announcementWhatsapp(
              {
                name: owner?.name ?? null,
                garageName: garage.name,
                title: row.title,
                body: row.body,
              },
              (owner?.locale ?? garage.defaultLocale) === 'ar' ? 'ar' : 'en',
            ),
          },
          whatsappAt: openedAt.get(garage.id)?.toISOString() ?? null,
        };
      }),
    };
  }

  /**
   * Step 7.28: an admin opened the message on their own WhatsApp for this garage. One row
   * per garage in the log, like the messages garages send by WhatsApp (flow.md 9.7);
   * opening it again updates the time.
   */
  async whatsappOpened(id: string, garageId: string): Promise<AnnouncementDetail> {
    requireSuperAdmin(this.context);
    const garage = (await this.get(id)).garageList.find((g) => g.id === garageId);
    if (!garage) throw notFound();
    const owner = await this.db.user.findFirst({
      where: { garageId, role: 'OWNER', isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true, locale: true },
    });
    const dedupeKey = `ANNOUNCEMENT:${id}:${garageId}:WHATSAPP`;
    await this.db.notification.upsert({
      where: { garageId_dedupeKey: { garageId, dedupeKey } },
      update: { sentAt: new Date() },
      create: {
        garageId,
        userId: owner?.id,
        channel: 'WHATSAPP',
        type: 'ANNOUNCEMENT',
        template: 'announcement',
        locale: owner?.locale === 'ar' ? 'ar' : 'en',
        recipient: garage.whatsapp.phone,
        payload: {},
        dedupeKey,
        refType: 'announcement',
        refId: id,
        status: 'SENT',
        sentAt: new Date(),
      },
    });
    return this.get(id);
  }

  /** Takes the banner down everywhere now; emails already sent stay sent. */
  async end(id: string): Promise<AnnouncementDetail> {
    requireSuperAdmin(this.context);
    const row = await this.db.announcement.findUnique({ where: { id } });
    if (!row) throw notFound();
    const now = new Date();
    if (!row.showUntil || row.showUntil > now) {
      await this.db.announcement.update({ where: { id }, data: { showUntil: now } });
    }
    return this.get(id);
  }

  private include() {
    return {
      sentBy: { select: { id: true, name: true } },
      _count: { select: { garages: true, dismissals: true } },
    } satisfies Prisma.AnnouncementInclude;
  }

  private async counts(ids: string[]): Promise<Map<string, Counts>> {
    const groups = await this.db.notification.groupBy({
      by: ['refId', 'channel', 'status'],
      where: { refType: 'announcement', refId: { in: ids } },
      _count: { _all: true },
    });
    const counts = new Map<string, Counts>();
    for (const g of groups) {
      if (!g.refId) continue;
      const c = counts.get(g.refId) ?? { emails: { sent: 0, failed: 0, queued: 0 }, whatsapp: 0 };
      if (g.channel === 'WHATSAPP') c.whatsapp += g._count._all;
      else if (g.status === 'SENT' || g.status === 'DELIVERED') c.emails.sent += g._count._all;
      else if (g.status === 'QUEUED') c.emails.queued += g._count._all;
      else c.emails.failed += g._count._all;
      counts.set(g.refId, c);
    }
    return counts;
  }

  private toItem(r: AnnouncementRow, counts: Map<string, Counts>): AnnouncementItem {
    return {
      id: r.id,
      title: r.title,
      body: r.body,
      createdAt: r.createdAt.toISOString(),
      sentBy: r.sentBy,
      showUntil: r.showUntil?.toISOString() ?? null,
      showing: !r.showUntil || r.showUntil > new Date(),
      emailSent: r.emailSent,
      garages: r._count.garages,
      emails: counts.get(r.id)?.emails ?? { sent: 0, failed: 0, queued: 0 },
      whatsapp: counts.get(r.id)?.whatsapp ?? 0,
      dismissals: r._count.dismissals,
    };
  }
}
