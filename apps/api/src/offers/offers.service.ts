import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  type CreateOfferInput,
  ERROR_CODES,
  type OfferItem,
  type OfferListQuery,
  type Paginated,
  type UpdateOfferInput,
  offerState,
} from '@gearva/contracts';
import type { Branch, Offer, Prisma, TenantTx } from '@gearva/database';
import { RequestContext } from '../common/context/request-context';
import { TenantDb } from '../common/db/tenant-db';
import { AppException } from '../common/errors/app-exception';
import { paginated, toSkipTake } from '../common/pagination';
import { offerPayload } from '../notifications/templates/offer';
import { FILE_STORAGE, type FileStorage } from '../files/file-storage';
import { imageType } from '../files/image-type';

export function offerNotFound(): AppException {
  return new AppException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Offer not found');
}

function notYours(): AppException {
  return new AppException(
    HttpStatus.FORBIDDEN,
    ERROR_CODES.FORBIDDEN,
    'You can only change the offers of your own branch',
  );
}

function badRequest(message: string): AppException {
  return new AppException(HttpStatus.BAD_REQUEST, ERROR_CODES.BAD_REQUEST, message);
}

type OfferRow = Offer & {
  _count: { views: number };
  branch: Pick<Branch, 'id' | 'code' | 'name'> | null;
};
const NOT_SENT: OfferItem['sent'] = { app: 0, email: 0, waiting: 0 };

function toItem(
  offer: OfferRow,
  ownBranchId: string | null,
  sent: OfferItem['sent'] = NOT_SENT,
): OfferItem {
  const startsAt = offer.startsAt.toISOString();
  const expiresAt = offer.expiresAt?.toISOString() ?? null;
  return {
    id: offer.id,
    title: offer.title,
    body: offer.body,
    hasImage: offer.imageFileId !== null,
    discountType: offer.discountType,
    discountValue: offer.discountValue,
    startsAt,
    expiresAt,
    isActive: offer.isActive,
    state: offerState({ isActive: offer.isActive, startsAt, expiresAt }),
    viewCount: offer._count.views,
    branch: offer.branch,
    canEdit: ownBranchId === null || offer.branchId === ownBranchId,
    sent,
    createdAt: offer.createdAt.toISOString(),
  };
}

const WITH_VIEWS = {
  _count: { select: { views: true } },
  branch: { select: { id: true, code: true, name: true } },
} as const;

/**
 * A garage's offers (flow.md 10, step 6.5): OWNER and MANAGER create and edit them; the
 * owner app shows the active ones to the garage's customers. Never deleted: switched off
 * with isActive (database.md 6.1). An offer is for one branch's customers or the whole
 * garage (step 7.27). A manager of one branch makes offers for that branch, and sees the
 * garage's own without changing them. Sending: offer-send.service.ts. Targeting is still
 * Phase 7 (`target = ALL`).
 */
@Injectable()
export class OffersService {
  constructor(
    private readonly db: TenantDb,
    private readonly context: RequestContext,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
  ) {}

  private get ownBranchId(): string | null {
    return this.context.actor?.branchId ?? null;
  }

  /** The offers the acting person sees: every one, or their branch's and the garage's. */
  visible(): Prisma.OfferWhereInput {
    const own = this.ownBranchId;
    return own ? { OR: [{ branchId: own }, { branchId: null }] } : {};
  }

  /** How many customers each offer was sent to; staff of one branch count theirs. */
  private async sentCounts(tx: TenantTx, ids: string[]): Promise<Map<string, OfferItem['sent']>> {
    const own = this.ownBranchId;
    const rows = await tx.notification.groupBy({
      by: ['refId', 'channel', 'status'],
      where: {
        garageId: this.db.garageId,
        type: 'OFFER',
        refType: 'offer',
        refId: { in: ids },
        ...(own ? { branchId: own } : {}),
      },
      _count: { _all: true },
    });
    const counts = new Map<string, OfferItem['sent']>(ids.map((id) => [id, { ...NOT_SENT }]));
    for (const r of rows) {
      const sent = counts.get(r.refId ?? '');
      if (!sent) continue;
      if (r.status === 'QUEUED') sent.waiting += r._count._all;
      else if (r.status === 'SENT') sent[r.channel === 'EMAIL' ? 'email' : 'app'] += r._count._all;
    }
    return counts;
  }

  async list(query: OfferListQuery): Promise<Paginated<OfferItem>> {
    const where = { garageId: this.db.garageId, ...this.visible() };
    const [rows, total, sent] = await this.db.run(async (tx) => {
      const found = await tx.offer.findMany({
        where,
        include: WITH_VIEWS,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(query),
      });
      const counted = await tx.offer.count({ where });
      return [
        found,
        counted,
        await this.sentCounts(
          tx,
          found.map((o) => o.id),
        ),
      ] as const;
    });
    return paginated(
      rows.map((r) => toItem(r, this.ownBranchId, sent.get(r.id))),
      total,
      query,
    );
  }

  async detail(offerId: string): Promise<OfferItem> {
    const garageId = this.db.garageId;
    const offer = await this.db.run((tx) =>
      tx.offer.findFirst({
        where: { id: offerId, garageId, ...this.visible() },
        include: WITH_VIEWS,
      }),
    );
    if (!offer) throw offerNotFound();
    const sent = await this.db.run((tx) => this.sentCounts(tx, [offer.id]));
    return toItem(offer, this.ownBranchId, sent.get(offer.id));
  }

  async create(input: CreateOfferInput): Promise<OfferItem> {
    const garageId = this.db.garageId;
    const createdById = this.context.actor?.id;
    if (!createdById) throw new Error('An offer needs a signed-in staff member');
    const own = this.ownBranchId;
    if (own && input.branchId !== undefined && input.branchId !== own) throw notYours();
    const branchId = own ?? input.branchId ?? null;
    const offer = await this.db.run(async (tx) => {
      if (branchId && !(await tx.branch.findFirst({ where: { id: branchId, garageId } }))) {
        throw new AppException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Branch not found');
      }
      return tx.offer.create({
        data: {
          garageId,
          branchId,
          title: input.title,
          body: input.body,
          discountType: input.discountType,
          discountValue: input.discountValue,
          startsAt: input.startsAt ? new Date(input.startsAt) : new Date(),
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          isActive: input.isActive ?? true,
          target: 'ALL',
          createdById,
        },
        include: WITH_VIEWS,
      });
    });
    return toItem(offer, own);
  }

  /** The result is checked as a whole: a PERCENT at most 100, the end after the start. */
  async update(offerId: string, input: UpdateOfferInput): Promise<OfferItem> {
    const garageId = this.db.garageId;
    const offer = await this.db.run(async (tx) => {
      const current = await tx.offer.findFirst({
        where: { id: offerId, garageId, ...this.visible() },
      });
      if (!current) throw offerNotFound();
      this.assertMine(current);
      const discountType = input.discountType ?? current.discountType;
      const discountValue = input.discountValue ?? current.discountValue;
      const startsAt = input.startsAt ? new Date(input.startsAt) : current.startsAt;
      const expiresAt =
        input.expiresAt === undefined
          ? current.expiresAt
          : input.expiresAt === null
            ? null
            : new Date(input.expiresAt);
      if (discountType === 'PERCENT' && discountValue > 100) {
        throw badRequest('A percent discount is at most 100');
      }
      if (expiresAt && expiresAt <= startsAt) throw badRequest('The end must be after the start');
      const updated = await tx.offer.update({
        where: { id: current.id },
        data: {
          title: input.title,
          body: input.body,
          discountType,
          discountValue,
          startsAt,
          expiresAt,
          isActive: input.isActive,
        },
        include: WITH_VIEWS,
      });
      // Messages still waiting (night, emails a day) say what the offer says now.
      const garage = await tx.garage.findUniqueOrThrow({ where: { id: garageId } });
      await tx.notification.updateMany({
        where: {
          garageId,
          type: 'OFFER',
          refType: 'offer',
          refId: updated.id,
          status: 'QUEUED',
        },
        data: { payload: offerPayload(updated, garage) },
      });
      return updated;
    });
    return this.detail(offer.id);
  }

  /** An offer of the whole garage is not for a manager of one branch to change. */
  private assertMine(offer: { branchId: string | null }): void {
    const own = this.ownBranchId;
    if (own && offer.branchId !== own) throw notYours();
  }

  /** PNG or JPEG, checked from the bytes. A new image replaces the old one. */
  async saveImage(offerId: string, bytes: Buffer): Promise<OfferItem> {
    const mimeType = imageType(bytes);
    if (!mimeType) throw badRequest('The image must be a PNG or JPEG');
    const garageId = this.db.garageId;
    const createdById = this.context.actor?.id;
    if (!createdById) throw new Error('An image needs a signed-in staff member');
    const current = await this.detail(offerId);
    this.assertMine({ branchId: current.branch?.id ?? null });
    const storageKey = `garages/${garageId}/offers/${offerId}-${randomUUID()}`;
    await this.storage.put(storageKey, bytes, mimeType);
    const offer = await this.db.run(async (tx) => {
      const file = await tx.file.create({
        data: {
          garageId,
          kind: 'OFFER_IMAGE',
          storageKey,
          mimeType,
          sizeBytes: bytes.length,
          createdById,
        },
      });
      return tx.offer.update({
        where: { id: offerId },
        data: { imageFileId: file.id },
        include: WITH_VIEWS,
      });
    });
    return this.detail(offer.id);
  }

  async image(offerId: string): Promise<{ bytes: Buffer; mimeType: string }> {
    const garageId = this.db.garageId;
    const file = await this.db.run(async (tx) => {
      const offer = await tx.offer.findFirst({
        where: { id: offerId, garageId, ...this.visible() },
        include: { image: true },
      });
      if (!offer) throw offerNotFound();
      return offer.image;
    });
    const bytes = file ? await this.storage.get(file.storageKey) : null;
    if (!file || !bytes) throw offerNotFound();
    return { bytes, mimeType: file.mimeType };
  }
}
