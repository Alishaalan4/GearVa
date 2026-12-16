import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type CreateCustomerInput,
  type CreateCustomerResponse,
  type CustomerBranches,
  type CustomerDetail,
  type CustomerListItem,
  type CustomerListQuery,
  ERROR_CODES,
  type OwnerAppStatus,
  type Paginated,
  type UpdateCustomerInput,
  normalizePlate,
} from '@gearva/contracts';
import { type Branch, type CustomerBranch, Prisma, type TenantTx } from '@gearva/database';
import { AuditService } from '../audit/audit.service';
import { RequestContext } from '../common/context/request-context';
import { TenantDb } from '../common/db/tenant-db';
import { AppException } from '../common/errors/app-exception';
import { paginated, toSkipTake } from '../common/pagination';
import { OwnerAuthService } from '../owners/owner-auth.service';
import { SystemSettingsService } from '../system-settings/system-settings.service';
import { carStatuses, worstStatus } from '../vehicles/car-status';
import {
  carInBranch,
  customerAt,
  customerInBranch,
  linkCustomer,
  phoneEndsWith,
} from './branch-scope';
import { toCustomerSummary, toVehicleItem } from './mappers';

export function customerNotFound(): AppException {
  return new AppException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Customer not found');
}

function phoneNotAvailable(): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    ERROR_CODES.PHONE_NOT_AVAILABLE,
    'This phone number cannot be used for this customer',
  );
}

/** The customer's branches, the home one first, then by code. */
function toBranches(links: (CustomerBranch & { branch: Branch })[]): CustomerBranches {
  return [...links]
    .sort(
      (a, b) =>
        Number(b.isHome) - Number(a.isHome) ||
        a.branch.code.localeCompare(b.branch.code, 'en', { numeric: true }),
    )
    .map(({ branch }) => ({ id: branch.id, code: branch.code, name: branch.name }));
}

/**
 * A garage's customers (flow.md 3.1, database.md 4.3). The phone belongs to the global
 * owner, reached only through find_or_create_owner() and the linked-only read policy
 * (database.md 6.6); everything else is the garage's own data, always through TenantDb.
 * Staff of one branch reach only that branch's customers (flow.md 1.1, branch-scope.ts).
 */
@Injectable()
export class CustomersService {
  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditService,
    private readonly ownerAuth: OwnerAuthService,
    private readonly systemSettings: SystemSettingsService,
    private readonly context: RequestContext,
  ) {}

  /** The branch the acting person is bound to; null sees every branch. */
  private get ownBranchId(): string | null {
    return this.context.actor?.branchId ?? null;
  }

  /**
   * flow.md 3.1: find or create the person by phone or email, then link them here. A
   * phone or email this garage already has returns the existing customer (`created: false`). One
   * known only at another branch becomes new here, with this branch's own file, and says
   * nothing about the other branch (step 7.18, flow.md 1.1).
   */
  async create(input: CreateCustomerInput): Promise<CreateCustomerResponse> {
    let outcome: { customerId: string; created: boolean };
    try {
      outcome = await this.db.run((tx) => this.findOrLink(tx, input));
    } catch (error) {
      // Two requests adding the same person at once: the second one finds the first.
      const duplicate =
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
      if (!duplicate) throw error;
      outcome = await this.db.run((tx) => this.findOrLink(tx, input));
    }
    const detail = await this.load(outcome.customerId);
    return { ...detail, created: outcome.created };
  }

  /**
   * The garage's customers, newest first, one page at a time (README 5.4: paginated,
   * rate limited, never exported). `q` matches the name, or the end of the phone.
   */
  async list(query: CustomerListQuery): Promise<Paginated<CustomerListItem>> {
    const garageId = this.db.garageId;
    const q = query.q?.trim() ?? '';
    const digits = q.replace(/\D/g, '').replace(/^0+/, '');
    const plate = normalizePlate(q);
    const branchId = this.ownBranchId;
    const named: Prisma.StringFilter = { contains: q, mode: 'insensitive' };
    const filter: Prisma.GarageCustomerWhereInput = q
      ? {
          OR: [
            // the name in this branch's file, never the one another branch gave them
            ...(branchId
              ? [
                  { branches: { some: { branchId, name: named } } },
                  { name: named, branches: { some: { branchId, isHome: true } } },
                ]
              : [{ name: named }]),
            // step 7.23: their email, as this branch has it
            ...(q.includes('@')
              ? branchId
                ? [
                    { branches: { some: { branchId, email: named } } },
                    { email: named, branches: { some: { branchId, isHome: true } } },
                  ]
                : [{ email: named }]
              : []),
            ...(digits.length >= 4 ? [phoneEndsWith(digits, branchId)] : []),
            // step 7.13: a plate, by its beginning, as the search page
            ...(plate.length >= 2
              ? [
                  {
                    vehicles: {
                      some: {
                        deletedAt: null,
                        plateNormalized: { startsWith: plate },
                        ...carInBranch(branchId),
                      },
                    },
                  },
                ]
              : []),
          ],
        }
      : {};
    const where: Prisma.GarageCustomerWhereInput = {
      garageId,
      deletedAt: null,
      ...customerInBranch(branchId ?? query.branchId),
      ...filter,
    };
    const { defaultDailyKm } = await this.systemSettings.get();
    const [rows, total, statuses, showBranches] = await this.db.run(async (tx) => {
      const found = await tx.garageCustomer.findMany({
        where,
        include: {
          owner: true,
          branches: { include: { branch: true } },
          vehicles: {
            where: { deletedAt: null, ...carInBranch(branchId) },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...toSkipTake(query),
      });
      const counted = await tx.garageCustomer.count({ where });
      const cars = found.flatMap((c) => c.vehicles);
      return [
        found,
        counted,
        await carStatuses(tx, garageId, cars, defaultDailyKm, branchId),
        await this.showBranches(tx),
      ] as const;
    });
    const items = rows.map((c): CustomerListItem => ({
      ...toCustomerSummary(customerAt(c, branchId)),
      branches: showBranches ? toBranches(c.branches) : [],
      vehicleCount: c.vehicles.length,
      createdAt: c.createdAt.toISOString(),
      plates: c.vehicles.map((v) => v.plate),
      status: worstStatus(c.vehicles.map((v) => statuses.get(v.id) ?? 'NONE')),
    }));
    return paginated(items, total, query);
  }

  /** The customer with their cars. Viewing a customer is audit logged (flow.md 12). */
  async detail(customerId: string): Promise<CustomerDetail> {
    const detail = await this.load(customerId);
    await this.audit.record({
      action: 'customer.view',
      entityType: 'customer',
      entityId: detail.id,
    });
    return detail;
  }

  async update(customerId: string, input: UpdateCustomerInput): Promise<CustomerDetail> {
    const garageId = this.db.garageId;
    await this.db.run(async (tx) => {
      const current = await tx.garageCustomer.findFirst({
        where: {
          id: customerId,
          garageId,
          deletedAt: null,
          ...customerInBranch(this.ownBranchId),
        },
        include: { owner: true, branches: true },
      });
      if (!current) throw customerNotFound();
      const seen = customerAt(current, this.ownBranchId);
      if (input.email === null && !input.phone && !seen.owner.phone) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.CUSTOMER_CONTACT_REQUIRED,
          'A customer needs a phone number or an email',
        );
      }
      if (input.phone || input.email) {
        const [row] = await tx.$queryRaw<{ outcome: 'OK' | 'PHONE_USED' }[]>`
          SELECT set_owner_contact(${current.ownerId}::uuid, ${input.phone ?? null}::text,
                                   ${input.email ?? null}::text, ${seen.email}::text) AS outcome`;
        if (row?.outcome !== 'OK') throw phoneNotAvailable();
      }
      const details = { name: input.name, notes: input.notes, email: input.email };
      const phoneKnown = input.phone ? true : undefined;
      const link = current.branches.find((b) => b.branchId === this.ownBranchId);
      const ownFile = link !== undefined && !link.isHome;
      if (ownFile && (phoneKnown || Object.values(details).some((v) => v !== undefined))) {
        await tx.customerBranch.updateMany({
          where: { garageId, garageCustomerId: current.id, branchId: link.branchId },
          data: { ...details, phoneKnown },
        });
      }
      // What the customer asked for (no reminders, no offers) holds for the whole garage.
      await tx.garageCustomer.update({
        where: { id: current.id },
        data: {
          ...(ownFile ? {} : { ...details, phoneKnown }),
          remindersOptOut: input.remindersOptOut,
          marketingOptOut: input.marketingOptOut,
        },
      });
    });
    return this.load(customerId);
  }

  /**
   * flow.md 2.4: the owner or a manager takes the app password away, for a customer who
   * forgot it and has no email, or whose account someone else opened. The customer then
   * creates a new one in the app. Refused when it would open data this person may not see:
   * the customer of another garage, or of a branch that is not theirs.
   */
  async resetAppPassword(customerId: string): Promise<CustomerDetail> {
    const garageId = this.db.garageId;
    const own = this.ownBranchId;
    const customer = await this.db.run((tx) =>
      tx.garageCustomer.findFirst({
        where: { id: customerId, garageId, deletedAt: null, ...customerInBranch(own) },
        include: { branches: true },
      }),
    );
    if (!customer) throw customerNotFound();
    if (own && customer.branches.some((b) => b.branchId !== own)) {
      throw new AppException(
        HttpStatus.CONFLICT,
        ERROR_CODES.PASSWORD_RESET_NOT_ALLOWED,
        'This password cannot be reset here',
      );
    }
    await this.ownerAuth.resetByGarage(customer.ownerId, garageId);
    return this.load(customerId);
  }

  private async findOrLink(
    tx: TenantTx,
    input: CreateCustomerInput,
  ): Promise<{ customerId: string; created: boolean }> {
    const garageId = this.db.garageId;
    const garage = await tx.garage.findUniqueOrThrow({
      where: { id: garageId },
      select: { defaultLocale: true },
    });
    const chosen = await this.branchFor(tx, input.branchId);
    const locale = garage.defaultLocale === 'en' ? 'en' : 'ar';
    const phoneKnown = Boolean(input.phone);
    // The owner's name and locale are used only when the person is new (flow.md 3.1).
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT find_or_create_owner(${input.phone ?? null}::text, ${input.email ?? null}::text,
                                  ${input.name}, ${locale}) AS id`;
    const ownerId = row?.id;
    if (!ownerId) throw new Error('find_or_create_owner returned no id');

    const existing = await tx.garageCustomer.findUnique({
      where: { garageId_ownerId: { garageId, ownerId } },
      include: { branches: true },
    });
    if (existing) {
      // A customer removed earlier comes back with the garage's history intact.
      if (existing.deletedAt) {
        await tx.garageCustomer.update({ where: { id: existing.id }, data: { deletedAt: null } });
      }
      // Known from another branch: one person, with this branch's own file.
      const isNewHere = chosen !== null && !existing.branches.some((b) => b.branchId === chosen);
      if (isNewHere) {
        await linkCustomer(tx, {
          garageId,
          garageCustomerId: existing.id,
          branchId: chosen,
          isHome: false,
          name: input.name,
          phoneKnown,
          email: input.email ?? null,
          notes: input.notes ?? null,
        });
      }
      // Added by email before, and now with the phone: it is theirs to see.
      if (!isNewHere && phoneKnown) {
        const link = existing.branches.find((b) => b.branchId === this.ownBranchId && !b.isHome);
        if (link && !link.phoneKnown) {
          await tx.customerBranch.updateMany({
            where: { garageId, garageCustomerId: existing.id, branchId: link.branchId },
            data: { phoneKnown },
          });
        } else if (!link && !existing.phoneKnown) {
          await tx.garageCustomer.update({ where: { id: existing.id }, data: { phoneKnown } });
        }
      }
      // Branch staff are not told that another branch knows them.
      const created = isNewHere && this.ownBranchId !== null;
      return { customerId: existing.id, created };
    }

    const customer = await tx.garageCustomer.create({
      data: {
        garageId,
        ownerId,
        name: input.name,
        notes: input.notes ?? null,
        email: input.email ?? null,
        phoneKnown,
      },
    });
    const branchId =
      chosen ?? (await tx.branch.findFirstOrThrow({ where: { garageId, isMain: true } })).id;
    await linkCustomer(tx, { garageId, garageCustomerId: customer.id, branchId, isHome: true });
    return { customerId: customer.id, created: true };
  }

  /** Staff of one branch always use it; the others may choose one (null = not chosen). */
  private async branchFor(tx: TenantTx, requested: string | undefined): Promise<string | null> {
    const own = this.ownBranchId;
    if (own && requested && requested !== own) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ERROR_CODES.FORBIDDEN,
        'You can only add customers to your own branch',
      );
    }
    if (own || !requested) return own;
    const branch = await tx.branch.findFirst({
      where: { id: requested, garageId: this.db.garageId },
    });
    if (!branch) {
      throw new AppException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Branch not found');
    }
    if (!branch.isActive) {
      throw new AppException(
        HttpStatus.CONFLICT,
        ERROR_CODES.BRANCH_INACTIVE,
        'This branch is deactivated',
      );
    }
    return branch.id;
  }

  /** Branch staff never learn of other branches; one branch alone is not worth showing. */
  private async showBranches(tx: TenantTx): Promise<boolean> {
    if (this.ownBranchId) return false;
    return (await tx.branch.count({ where: { garageId: this.db.garageId } })) > 1;
  }

  private async load(customerId: string): Promise<CustomerDetail> {
    const garageId = this.db.garageId;
    const branchId = this.ownBranchId;
    const [found, showBranches] = await this.db.run(async (tx) => [
      await tx.garageCustomer.findFirst({
        where: {
          id: customerId,
          garageId,
          deletedAt: null,
          ...customerInBranch(branchId),
        },
        include: {
          owner: true,
          branches: { include: { branch: true } },
          vehicles: {
            where: { deletedAt: null, ...carInBranch(branchId) },
            orderBy: { createdAt: 'asc' },
          },
        },
      }),
      await this.showBranches(tx),
    ]);
    if (!found) throw customerNotFound();
    const customer = customerAt(found, branchId);
    // Since when this branch knows them.
    const link = branchId ? found.branches.find((b) => b.branchId === branchId) : undefined;
    const since = link && !link.isHome ? link.createdAt : found.createdAt;
    // Whether the person uses the app, never their login email: another garage may have
    // sent the invite that set it (database.md 4.3: one garage never sees another's data).
    const appStatus: OwnerAppStatus = customer.owner.passwordHash ? 'ACTIVE' : 'NONE';
    return {
      ...toCustomerSummary(customer),
      branches: showBranches ? toBranches(found.branches) : [],
      notes: customer.notes,
      remindersOptOut: customer.remindersOptOut,
      marketingOptOut: customer.marketingOptOut,
      createdAt: since.toISOString(),
      vehicles: customer.vehicles.map(toVehicleItem),
      appStatus,
      appSince:
        appStatus === 'ACTIVE' ? (customer.owner.passwordSetAt?.toISOString() ?? null) : null,
    };
  }
}
