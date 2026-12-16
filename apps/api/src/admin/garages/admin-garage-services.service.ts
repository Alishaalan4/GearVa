import { randomBytes } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type CreateGarageServiceInput,
  ERROR_CODES,
  GARAGE_SERVICE_PREFIX,
  type GarageServiceItem,
  OTHER_SERVICE_CODE,
  type UpdateGarageServiceInput,
  kmToMiles,
} from '@gearva/contracts';
import type { ServiceType } from '@gearva/database';
import { RequestContext } from '../../common/context/request-context';
import { PlatformDb } from '../../common/db/platform-db';
import { AppException } from '../../common/errors/app-exception';
import { requireSuperAdmin } from '../admin-roles';

/**
 * Step 7.28 (flow.md 11.4, user request 2026-12-15): services only one garage offers, added
 * by Gearva on the garage's page. They are `service_types` rows of that garage whose code
 * starts with GARAGE_SERVICE_PREFIX, so they never replace a default one, and no other
 * garage reads them (RLS). Any admin reads, super admins change. Never deleted, only hidden:
 * visits, invoices and reminders already made keep the name.
 */
@Injectable()
export class AdminGarageServicesService {
  constructor(
    private readonly platformDb: PlatformDb,
    private readonly context: RequestContext,
  ) {}

  private get db() {
    return this.platformDb.client;
  }

  async list(garageId: string): Promise<GarageServiceItem[]> {
    await this.assertGarage(garageId);
    const rows = await this.db.serviceType.findMany({
      where: { garageId, code: { startsWith: GARAGE_SERVICE_PREFIX } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(toItem);
  }

  async create(garageId: string, input: CreateGarageServiceInput): Promise<GarageServiceItem> {
    requireSuperAdmin(this.context);
    await this.assertGarage(garageId);
    await this.assertNewName(garageId, input);
    // Listed after the default services and before "Other".
    const other = await this.db.serviceType.findFirst({
      where: { garageId: null, code: OTHER_SERVICE_CODE },
      select: { sortOrder: true },
    });
    const created = await this.db.serviceType.create({
      data: {
        garageId,
        code: `${GARAGE_SERVICE_PREFIX}${randomBytes(6).toString('hex').toUpperCase()}`,
        nameEn: input.nameEn,
        nameAr: input.nameAr,
        defaultIntervalKm: input.defaultIntervalKm,
        defaultIntervalMi: toMiles(input.defaultIntervalKm),
        defaultIntervalMonths: input.defaultIntervalMonths,
        sortOrder: Math.max(0, (other?.sortOrder ?? 1) - 1),
      },
    });
    return toItem(created);
  }

  async update(
    garageId: string,
    id: string,
    input: UpdateGarageServiceInput,
  ): Promise<GarageServiceItem> {
    requireSuperAdmin(this.context);
    const current = await this.db.serviceType.findFirst({
      where: { id, garageId, code: { startsWith: GARAGE_SERVICE_PREFIX } },
    });
    if (!current) throw notFound('Service not found');
    if ((input.isActive ?? current.isActive) === true) {
      await this.assertNewName(
        garageId,
        { nameEn: input.nameEn ?? current.nameEn, nameAr: input.nameAr ?? current.nameAr },
        id,
      );
    }
    const updated = await this.db.serviceType.update({
      where: { id: current.id },
      data: {
        ...input,
        ...(input.defaultIntervalKm === undefined
          ? {}
          : { defaultIntervalMi: toMiles(input.defaultIntervalKm) }),
      },
    });
    return toItem(updated);
  }

  private async assertGarage(garageId: string): Promise<void> {
    const garage = await this.db.garage.findFirst({
      where: { id: garageId, deletedAt: null },
      select: { id: true },
    });
    if (!garage) throw notFound('Garage not found');
  }

  /** Two buttons with the same name would mix up the staff. */
  private async assertNewName(
    garageId: string,
    names: { nameEn: string; nameAr: string },
    exceptId?: string,
  ): Promise<void> {
    const same = await this.db.serviceType.findFirst({
      where: {
        isActive: true,
        ...(exceptId ? { id: { not: exceptId } } : {}),
        AND: [
          { OR: [{ garageId: null }, { garageId }] },
          {
            OR: [
              { nameEn: { equals: names.nameEn, mode: 'insensitive' } },
              { nameAr: names.nameAr },
            ],
          },
        ],
      },
      select: { id: true },
    });
    if (same) {
      throw new AppException(
        HttpStatus.CONFLICT,
        ERROR_CODES.SERVICE_TYPE_NAME_EXISTS,
        'This garage already has a service with this name',
      );
    }
  }
}

function notFound(message: string): AppException {
  return new AppException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, message);
}

/** Cars in miles use the same distance. */
function toMiles(km: number | null): number | null {
  return km === null ? null : Math.max(1, kmToMiles(km));
}

function toItem(t: ServiceType): GarageServiceItem {
  return {
    id: t.id,
    nameEn: t.nameEn,
    nameAr: t.nameAr,
    defaultIntervalKm: t.defaultIntervalKm,
    defaultIntervalMonths: t.defaultIntervalMonths,
    isActive: t.isActive,
  };
}
