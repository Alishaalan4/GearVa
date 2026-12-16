import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import {
  ERROR_CODES,
  type MessageChannel,
  type OfferAudience,
  type OfferAudienceQuery,
  type OfferSent,
  type SendOfferInput,
  offerState,
} from '@gearva/contracts';
import type { Notification, Offer, Prisma, TenantTx } from '@gearva/database';
import { RequestContext } from '../common/context/request-context';
import { TenantDb } from '../common/db/tenant-db';
import { AppException } from '../common/errors/app-exception';
import { ENV, type Env } from '../config/env';
import { customerAt, customerInBranch } from '../customers/branch-scope';
import { type NewNotification, NotificationsService } from '../notifications/notifications.service';
import { offerPayload } from '../notifications/templates/offer';
import { OffersService, offerNotFound } from './offers.service';

/** Rows written in one statement. */
const CHUNK = 500;

interface Recipient {
  ownerId: string;
  branchId: string | null;
  locale: 'en' | 'ar';
  app: boolean;
  email: string | null;
}

/**
 * Step 7.27 (flow.md 10): sending an offer to the garage's customers, in the owner app
 * (inbox and push) and by email. To the offer's branch; a garage-wide offer goes to the
 * sender's branch, or to the branch an owner chose, or to everyone. Never to someone who
 * turned offers off. Each person gets an offer once by each way (the dedupe key), so
 * sending again reaches only who is new.
 */
@Injectable()
export class OfferSendService {
  private readonly logger = new Logger(OfferSendService.name);

  constructor(
    private readonly db: TenantDb,
    private readonly context: RequestContext,
    private readonly offers: OffersService,
    private readonly notifications: NotificationsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** How many people each way reaches, and how many of them did not get it yet. */
  async audience(offerId: string, query: OfferAudienceQuery): Promise<OfferAudience> {
    return this.db.run(async (tx) => {
      const { people, optedOut, sent } = await this.load(tx, offerId, query.branchId);
      const count = (channel: MessageChannel) => {
        const reachable = people.filter((p) => (channel === 'APP' ? p.app : p.email));
        return {
          total: reachable.length,
          fresh: reachable.filter((p) => !sent.has(keyOf(offerId, p.ownerId, channel))).length,
        };
      };
      return {
        customers: people.length,
        optedOut,
        app: count('APP'),
        email: count('EMAIL'),
        emailsPerDay: this.env.OFFER_EMAILS_PER_DAY,
      };
    });
  }

  async send(offerId: string, input: SendOfferInput): Promise<OfferSent> {
    const garageId = this.db.garageId;
    const queued = await this.db.run(async (tx) => {
      const { offer, people } = await this.load(tx, offerId, input.branchId);
      const state = offerState({
        isActive: offer.isActive,
        startsAt: offer.startsAt.toISOString(),
        expiresAt: offer.expiresAt?.toISOString() ?? null,
      });
      if (state !== 'ACTIVE') {
        throw new AppException(
          HttpStatus.CONFLICT,
          ERROR_CODES.OFFER_NOT_ACTIVE,
          'Only an offer that customers see now can be sent',
        );
      }
      const garage = await tx.garage.findUniqueOrThrow({
        where: { id: garageId },
        select: { name: true, phone: true, timezone: true },
      });
      const payload = offerPayload(offer, garage);
      const rows: NewNotification[] = [];
      for (const p of people) {
        const common = {
          garageId,
          branchId: p.branchId,
          ownerId: p.ownerId,
          type: 'OFFER' as const,
          template: 'offer',
          locale: p.locale,
          payload,
          refType: 'offer',
          refId: offer.id,
        };
        if (input.sendBy.includes('APP') && p.app) {
          rows.push({
            ...common,
            channel: 'IN_APP',
            recipient: p.ownerId,
            dedupeKey: keyOf(offer.id, p.ownerId, 'APP'),
          });
        }
        if (input.sendBy.includes('EMAIL') && p.email) {
          rows.push({
            ...common,
            channel: 'EMAIL',
            recipient: p.email,
            dedupeKey: keyOf(offer.id, p.ownerId, 'EMAIL'),
          });
        }
      }
      const created: Pick<Notification, 'id' | 'garageId' | 'status' | 'channel'>[] = [];
      for (let i = 0; i < rows.length; i += CHUNK) {
        created.push(
          // Only what was really written comes back: who already had it is left out.
          ...(await tx.notification.createManyAndReturn({
            data: rows.slice(i, i + CHUNK).map((r) => ({ ...r, status: 'QUEUED' as const })),
            skipDuplicates: true,
            select: { id: true, garageId: true, status: true, channel: true },
          })),
        );
      }
      return created;
    });
    for (const row of queued) {
      try {
        await this.notifications.dispatch(row);
      } catch (error) {
        // Saved: the hourly job queues it again (flow.md 9.4).
        this.logger.error(`Could not queue offer ${row.id}`, error as Error);
      }
    }
    return {
      id: offerId,
      app: queued.filter((r) => r.channel === 'IN_APP').length,
      email: queued.filter((r) => r.channel === 'EMAIL').length,
    };
  }

  private async load(tx: TenantTx, offerId: string, chosen: string | undefined) {
    const garageId = this.db.garageId;
    const offer: Offer | null = await tx.offer.findFirst({
      where: { id: offerId, garageId, ...this.offers.visible() },
    });
    if (!offer) throw offerNotFound();
    const branchId = offer.branchId ?? this.context.actor?.branchId ?? chosen ?? null;
    const where: Prisma.GarageCustomerWhereInput = {
      garageId,
      deletedAt: null,
      ...customerInBranch(branchId),
    };
    const customers = await tx.garageCustomer.findMany({
      where: { ...where, marketingOptOut: false },
      include: { owner: true, branches: true },
      orderBy: { createdAt: 'asc' },
    });
    const optedOut = await tx.garageCustomer.count({ where: { ...where, marketingOptOut: true } });
    const earlier = await tx.notification.findMany({
      where: { garageId, type: 'OFFER', refType: 'offer', refId: offer.id },
      select: { dedupeKey: true },
    });
    // Two customers of a garage may share an address (a family): one email there.
    const addresses = new Set<string>();
    const people = customers.map((c): Recipient => {
      const { email } = customerAt(c, branchId);
      const address = email?.toLowerCase();
      const first = address !== undefined && !addresses.has(address);
      if (first) addresses.add(address);
      return {
        ownerId: c.ownerId,
        // Filed under the branch it is for, else under the customer's only branch.
        branchId: branchId ?? (c.branches.length === 1 ? (c.branches[0]?.branchId ?? null) : null),
        locale: c.owner.locale === 'en' ? 'en' : 'ar',
        app: c.owner.passwordHash !== null,
        email: first ? email : null,
      };
    });
    return { offer, people, optedOut, sent: new Set(earlier.map((n) => n.dedupeKey)) };
  }
}

function keyOf(offerId: string, ownerId: string, channel: MessageChannel): string {
  return `OFFER:${offerId}:${ownerId}:${channel}`;
}
