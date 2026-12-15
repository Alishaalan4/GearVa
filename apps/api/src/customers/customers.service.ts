import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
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
import {
  type Branch,
  type CustomerBranch,
  type Notification,
  Prisma,
  type TenantTx,
} from '@gearva/database';
import { AuditService } from '../audit/audit.service';
import { newAccessLink } from '../auth/access-links';
import { RequestContext } from '../common/context/request-context';
import { TenantDb } from '../common/db/tenant-db';
import { AppException } from '../common/errors/app-exception';
import { paginated, toSkipTake } from '../common/pagination';
import { ENV, type Env } from '../config/env';
import { NotificationsService } from '../notifications/notifications.service';
import { SystemSettingsService } from '../system-settings/system-settings.service';
import { carStatuses, worstStatus } from '../vehicles/car-status';
import {
  carInBranch,
  customerAt,
  customerInBranch,
  linkCustomer,
  messageBranch,
} from './branch-scope';
import { toCustomerSummary, toVehicleItem } from './mappers';

export function customerNotFound(): AppException {
  return new AppException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Customer not found');
}

function appAlreadyActive(): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    ERROR_CODES.OWNER_APP_ALREADY_ACTIVE,
    'This person already uses the owner app; their cars from this garage appear there',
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

type InviteOutcome = 'INVITED' | 'ALREADY_ACTIVE' | 'EMAIL_USED';

/**
 * A garage's customers (flow.md 3.1, database.md 4.3). The phone belongs to the global
 * owner, reached only through find_or_create_owner() and the linked-only read policy
 * (database.md 6.6); everything else is the garage's own data, always through TenantDb.
 * Staff of one branch reach only that branch's customers (flow.md 1.1, branch-scope.ts).
 */
@Injectable()
export class CustomersService {
  private readonly logger = new Logger(CustomersService.name);

  constructor(
    private readonly db: TenantDb,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
    private readonly systemSettings: SystemSettingsService,
    private readonly context: RequestContext,
  ) {}

  /** The branch the acting person is bound to; null sees every branch. */
  private get ownBranchId(): string | null {
    return this.context.actor?.branchId ?? null;
  }

  /**
   * flow.md 3.1: find or create the owner by phone, then link them to this garage. A
   * phone this garage already has returns the existing customer (`created: false`). One
   * known only at another branch becomes new here, with this branch's own file, and says
   * nothing about the other branch (step 7.18, flow.md 1.1).
   */
  async create(input: CreateCustomerInput): Promise<CreateCustomerResponse> {
    let outcome: { customerId: string; created: boolean; invite: Notification | null };
    try {
      outcome = await this.db.run((tx) => this.findOrLink(tx, input));
    } catch (error) {
      // Two requests adding the same phone at once: the second one finds the first.
      const duplicate =
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
      if (!duplicate) throw error;
      outcome = await this.db.run((tx) => this.findOrLink(tx, input));
    }

    if (outcome.invite) {
      try {
        await this.notifications.dispatch(outcome.invite);
      } catch (error) {
        // The customer is saved; the row stays QUEUED (same rule as staff invites).
        this.logger.error(`Could not queue customer invite ${outcome.invite.id}`, error as Error);
      }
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
            ...(digits.length >= 4 ? [{ owner: { phone: { endsWith: digits } } }] : []),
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
        include: { branches: true },
      });
      if (!current) throw customerNotFound();
      const details = { name: input.name, notes: input.notes, email: input.email };
      const link = current.branches.find((b) => b.branchId === this.ownBranchId);
      const ownFile = link !== undefined && !link.isHome;
      if (ownFile && Object.values(details).some((v) => v !== undefined)) {
        await tx.customerBranch.updateMany({
          where: { garageId, garageCustomerId: current.id, branchId: link.branchId },
          data: details,
        });
      }
      // What the customer asked for (no reminders, no offers) holds for the whole garage.
      await tx.garageCustomer.update({
        where: { id: current.id },
        data: {
          ...(ownFile ? {} : details),
          remindersOptOut: input.remindersOptOut,
          marketingOptOut: input.marketingOptOut,
        },
      });
    });
    return this.load(customerId);
  }

  /**
   * flow.md 2.4 step 1, "Invite to the app": emails the customer a link to set the
   * password of their owner app account. Uses the garage's contact email for the customer,
   * which becomes the person's login. The owner row is changed only by invite_owner()
   * (database.md 6.6), inside this garage's transaction.
   */
  async inviteToApp(customerId: string): Promise<CustomerDetail> {
    const garageId = this.db.garageId;
    const invite = await this.db.run(async (tx) => {
      const found = await tx.garageCustomer.findFirst({
        where: {
          id: customerId,
          garageId,
          deletedAt: null,
          ...customerInBranch(this.ownBranchId),
        },
        include: { owner: true, branches: true, garage: { select: { name: true } } },
      });
      if (!found) throw customerNotFound();
      const customer = customerAt(found, this.ownBranchId);
      if (customer.owner.passwordHash) throw appAlreadyActive();
      const email = customer.email?.trim().toLowerCase();
      if (!email) {
        throw new AppException(
          HttpStatus.BAD_REQUEST,
          ERROR_CODES.CUSTOMER_EMAIL_REQUIRED,
          'Add the customer’s email first',
        );
      }

      const locale = customer.owner.locale === 'en' ? 'en' : 'ar';
      const link = newAccessLink(
        this.env.APP_URL_WEBSITE ?? this.env.APP_URL_GARAGE,
        'invite',
        `/${locale}/owner/set-password`,
      );
      const [row] = await tx.$queryRaw<{ outcome: InviteOutcome }[]>`
        SELECT invite_owner(${customer.ownerId}::uuid, ${email}, ${link.tokenHash},
                            ${link.expiresAt}::timestamptz) AS outcome`;
      if (row?.outcome === 'ALREADY_ACTIVE') throw appAlreadyActive();
      if (row?.outcome === 'EMAIL_USED') {
        throw new AppException(
          HttpStatus.CONFLICT,
          ERROR_CODES.EMAIL_ALREADY_USED,
          'Another person uses this email for the owner app',
        );
      }
      if (row?.outcome !== 'INVITED') throw new Error('invite_owner returned no outcome');

      const sentAt = new Date();
      await tx.garageCustomer.update({
        where: { id: customer.id },
        data: { inviteSentAt: sentAt },
      });
      const { notification } = await this.notifications.record(tx, {
        garageId,
        ownerId: customer.ownerId,
        branchId: await messageBranch(tx, garageId, customer.id, this.ownBranchId),
        channel: 'EMAIL',
        type: 'INVITE',
        template: 'owner-invite',
        locale,
        recipient: email,
        payload: { name: customer.name, garageName: customer.garage.name, link: link.url },
        // One row per invite sent: "Send again" is a new intent.
        dedupeKey: `OWNER_INVITE:${customer.id}:${sentAt.getTime()}`,
        refType: 'customer',
        refId: customer.id,
      });
      return notification;
    });

    try {
      await this.notifications.dispatch(invite);
    } catch (error) {
      // The link is saved; the row stays QUEUED and the retry job picks it up (step 4.2).
      this.logger.error(`Could not queue owner invite ${invite.id}`, error as Error);
    }
    return this.load(customerId);
  }

  private async findOrLink(
    tx: TenantTx,
    input: CreateCustomerInput,
  ): Promise<{ customerId: string; created: boolean; invite: Notification | null }> {
    const garageId = this.db.garageId;
    const garage = await tx.garage.findUniqueOrThrow({
      where: { id: garageId },
      select: { name: true, defaultLocale: true },
    });
    const chosen = await this.branchFor(tx, input.branchId);
    const locale = garage.defaultLocale === 'en' ? 'en' : 'ar';
    // The owner's name and locale are used only when the phone is new (flow.md 3.1).
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT find_or_create_owner(${input.phone}, ${input.name}, ${locale}) AS id`;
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
          email: input.email ?? null,
          notes: input.notes ?? null,
        });
      }
      // Branch staff are not told that another branch knows them.
      const created = isNewHere && this.ownBranchId !== null;
      return { customerId: existing.id, created, invite: null };
    }

    const customer = await tx.garageCustomer.create({
      data: {
        garageId,
        ownerId,
        name: input.name,
        notes: input.notes ?? null,
        email: input.email ?? null,
      },
    });
    const branchId =
      chosen ?? (await tx.branch.findFirstOrThrow({ where: { garageId, isMain: true } })).id;
    await linkCustomer(tx, { garageId, garageCustomerId: customer.id, branchId, isHome: true });
    // flow.md 3.1 step 5: invite the customer to the owner app. Staff do not enter an
    // email, so it waits for WhatsApp: the row is stored and logged as SKIPPED.
    const { notification } = await this.notifications.record(tx, {
      garageId,
      ownerId,
      branchId,
      channel: 'WHATSAPP',
      type: 'INVITE',
      template: 'customer-app-invite',
      locale,
      recipient: input.phone,
      payload: { name: input.name, garageName: garage.name },
      dedupeKey: `CUSTOMER_INVITE:${customer.id}`,
      refType: 'customer',
      refId: customer.id,
    });
    return { customerId: customer.id, created: true, invite: notification };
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
    const appStatus: OwnerAppStatus = customer.owner.passwordHash
      ? 'ACTIVE'
      : customer.inviteSentAt
        ? 'INVITED'
        : 'NONE';
    return {
      ...toCustomerSummary(customer),
      branches: showBranches ? toBranches(found.branches) : [],
      notes: customer.notes,
      email: customer.email,
      remindersOptOut: customer.remindersOptOut,
      marketingOptOut: customer.marketingOptOut,
      createdAt: since.toISOString(),
      vehicles: customer.vehicles.map(toVehicleItem),
      appStatus,
      inviteSentAt: customer.inviteSentAt?.toISOString() ?? null,
    };
  }
}
