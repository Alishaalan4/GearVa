import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type CreateVehicleInput,
  ERROR_CODES,
  type PlateExistsDetails,
  type UpdateVehicleInput,
  type VehicleDetail,
  estimateCurrentKm,
  normalizePlate,
  toKm,
} from '@gearva/contracts';
import { Prisma, type TenantTx } from '@gearva/database';
import { AuditService } from '../audit/audit.service';
import { RequestContext } from '../common/context/request-context';
import { TenantDb } from '../common/db/tenant-db';
import { AppException } from '../common/errors/app-exception';
import {
  carAt,
  carInBranch,
  customerAt,
  customerInBranch,
  linkCar,
} from '../customers/branch-scope';
import { customerNotFound } from '../customers/customers.service';
import { toCustomerSummary, toVehicleItem } from '../customers/mappers';
import { SystemSettingsService } from '../system-settings/system-settings.service';
import { SuggestionsService } from '../suggestions/suggestions.service';

function vehicleNotFound(): AppException {
  return new AppException(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, 'Vehicle not found');
}

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * A garage's vehicles (flow.md 3.2, 3.2.1, database.md 4.3). The odometer is entered in
 * the car's unit and stored in km; it changes later only through visits (step 2.4).
 * A plate is unique per garage among cars that are not deleted. Staff of one branch reach
 * only the cars added or visited there (flow.md 1.1).
 */
@Injectable()
export class VehiclesService {
  constructor(
    private readonly db: TenantDb,
    private readonly suggestions: SuggestionsService,
    private readonly audit: AuditService,
    private readonly systemSettings: SystemSettingsService,
    private readonly context: RequestContext,
  ) {}

  /** The branch the acting person is bound to; null sees every branch. */
  private get ownBranchId(): string | null {
    return this.context.actor?.branchId ?? null;
  }

  /**
   * flow.md 3.2.1: a car for an existing customer (any number of cars per customer). One
   * this customer already has at another branch becomes visible here instead of a second
   * row: it is the same car, with its real last km (flow.md 1.1).
   */
  async create(customerId: string, input: CreateVehicleInput): Promise<VehicleDetail> {
    const garageId = this.db.garageId;
    const plateNormalized = normalizePlate(input.plate);
    let vehicleId: string;
    try {
      vehicleId = await this.db.run(async (tx) => {
        const customer = await tx.garageCustomer.findFirst({
          where: {
            id: customerId,
            garageId,
            deletedAt: null,
            ...customerInBranch(this.ownBranchId),
          },
          include: { branches: true },
        });
        if (!customer) throw customerNotFound();
        const own = this.ownBranchId;
        const known = own
          ? await tx.vehicle.findFirst({
              where: {
                garageId,
                plateNormalized,
                deletedAt: null,
                garageCustomerId: customer.id,
                branches: { none: { branchId: own } },
              },
            })
          : null;
        if (own && known) {
          await linkCar(tx, {
            garageId,
            vehicleId: known.id,
            branchId: own,
            isHome: false,
            notes: input.notes ?? null,
          });
          return known.id;
        }
        await this.assertPlateFree(tx, plateNormalized);

        const vehicle = await tx.vehicle.create({
          data: {
            garageId,
            garageCustomerId: customer.id,
            ownerId: customer.ownerId,
            plate: input.plate,
            plateNormalized,
            make: input.make,
            model: input.model,
            year: input.year ?? null,
            distanceUnit: input.distanceUnit,
            currentKm: toKm(input.odometer, input.distanceUnit),
            lastOdometerAt: new Date(),
            notes: input.notes ?? null,
          },
        });
        // People of all branches add it to the customer's home branch.
        const home = own ?? customer.branches.find((b) => b.isHome)?.branchId;
        if (!home) throw new Error(`Customer ${customer.id} has no home branch`);
        await linkCar(tx, { garageId, vehicleId: vehicle.id, branchId: home, isHome: true });
        await this.suggestions.record(tx, garageId, 'VEHICLE_MAKE', input.make);
        await this.suggestions.record(tx, garageId, 'VEHICLE_MODEL', input.model);
        return vehicle.id;
      });
    } catch (error) {
      // Two people adding the same plate at once: answer like the check would have.
      if (isUniqueViolation(error)) {
        await this.db.run((tx) => this.assertPlateFree(tx, plateNormalized));
      }
      throw error;
    }
    return this.load(vehicleId);
  }

  /** The car with its customer and today's estimated km. Viewing it is audit logged. */
  async detail(vehicleId: string): Promise<VehicleDetail> {
    const detail = await this.load(vehicleId);
    await this.audit.record({ action: 'vehicle.view', entityType: 'vehicle', entityId: detail.id });
    return detail;
  }

  async update(vehicleId: string, input: UpdateVehicleInput): Promise<VehicleDetail> {
    const garageId = this.db.garageId;
    try {
      await this.db.run(async (tx) => {
        const current = await tx.vehicle.findFirst({
          where: { id: vehicleId, garageId, deletedAt: null, ...carInBranch(this.ownBranchId) },
          include: { branches: true },
        });
        if (!current) throw vehicleNotFound();
        const plateNormalized = input.plate === undefined ? undefined : normalizePlate(input.plate);
        if (plateNormalized !== undefined && plateNormalized !== current.plateNormalized) {
          await this.assertPlateFree(tx, plateNormalized);
        }
        // A branch that is not the car's home keeps its own notes; the rest is the car's.
        const link = current.branches.find((b) => b.branchId === this.ownBranchId);
        const ownNotes = link !== undefined && !link.isHome;
        if (ownNotes && input.notes !== undefined) {
          await tx.vehicleBranch.updateMany({
            where: { garageId, vehicleId: current.id, branchId: link.branchId },
            data: { notes: input.notes },
          });
        }
        await tx.vehicle.update({
          where: { id: current.id },
          data: {
            plate: input.plate,
            plateNormalized,
            make: input.make,
            model: input.model,
            year: input.year,
            distanceUnit: input.distanceUnit,
            ...(ownNotes ? {} : { notes: input.notes }),
          },
        });
        if (input.make && input.make !== current.make) {
          await this.suggestions.record(tx, garageId, 'VEHICLE_MAKE', input.make);
        }
        if (input.model && input.model !== current.model) {
          await this.suggestions.record(tx, garageId, 'VEHICLE_MODEL', input.model);
        }
      });
    } catch (error) {
      if (isUniqueViolation(error) && input.plate !== undefined) {
        await this.db.run((tx) => this.assertPlateFree(tx, normalizePlate(input.plate as string)));
      }
      throw error;
    }
    return this.load(vehicleId);
  }

  /** flow.md 3.2 step 4: an existing plate shows the existing car instead of failing. */
  private async assertPlateFree(tx: TenantTx, plateNormalized: string): Promise<void> {
    const existing = await tx.vehicle.findFirst({
      where: { garageId: this.db.garageId, plateNormalized, deletedAt: null },
      include: { branches: true, customer: { include: { owner: true, branches: true } } },
    });
    if (!existing) return;
    const own = this.ownBranchId;
    if (own && !existing.branches.some((b) => b.branchId === own)) {
      throw new AppException(
        HttpStatus.CONFLICT,
        ERROR_CODES.VEHICLE_PLATE_OTHER_BRANCH,
        'This plate belongs to a customer of another branch',
      );
    }
    const details: PlateExistsDetails = {
      vehicle: toVehicleItem(existing),
      customer: toCustomerSummary(customerAt(existing.customer, own)),
    };
    throw new AppException(
      HttpStatus.CONFLICT,
      ERROR_CODES.VEHICLE_PLATE_EXISTS,
      'A car with this plate already exists in this garage',
      { ...details },
    );
  }

  private async load(vehicleId: string): Promise<VehicleDetail> {
    const garageId = this.db.garageId;
    const own = this.ownBranchId;
    const [found, settings] = await this.db.run(
      async (tx) =>
        [
          await tx.vehicle.findFirst({
            where: { id: vehicleId, garageId, deletedAt: null, ...carInBranch(own) },
            include: { branches: true, customer: { include: { owner: true, branches: true } } },
          }),
          await tx.garageSettings.findUnique({
            where: { garageId },
            select: { defaultDailyKm: true },
          }),
        ] as const,
    );
    if (!found) throw vehicleNotFound();
    const vehicle = carAt(found, own);
    const avgDailyKm = vehicle.avgDailyKm === null ? null : Number(vehicle.avgDailyKm);
    return {
      ...toVehicleItem(vehicle),
      notes: vehicle.notes,
      lastOdometerAt: vehicle.lastOdometerAt?.toISOString() ?? null,
      avgDailyKm,
      estimatedKm: estimateCurrentKm({
        currentKm: vehicle.currentKm,
        lastOdometerAt: vehicle.lastOdometerAt,
        avgDailyKm,
        garageDefaultDailyKm: settings?.defaultDailyKm,
        systemDefaultDailyKm: (await this.systemSettings.get()).defaultDailyKm,
      }),
      customer: toCustomerSummary(customerAt(vehicle.customer, own)),
      createdAt: vehicle.createdAt.toISOString(),
    };
  }
}
