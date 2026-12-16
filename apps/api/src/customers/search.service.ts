import { Injectable } from '@nestjs/common';
import {
  type DistanceUnit,
  type Paginated,
  type SearchQuery,
  type SearchResult,
  normalizePlate,
} from '@gearva/contracts';
import { Prisma } from '@gearva/database';
import { RequestContext } from '../common/context/request-context';
import { TenantDb } from '../common/db/tenant-db';
import { paginated, toSkipTake } from '../common/pagination';
import { SystemSettingsService } from '../system-settings/system-settings.service';
import { carStatuses } from '../vehicles/car-status';

/** Only digits, spaces and + - ( ) . : what someone types for a phone number. */
const PHONE_LIKE = /^[\d\s+\-().]+$/;
/** A phone search needs at least this many digits, so "12" never lists half the garage. */
const MIN_PHONE_DIGITS = 4;
/** A name is matched anywhere in it, from this many characters with a letter. */
const MIN_NAME_CHARS = 2;

interface Row {
  customer_id: string;
  customer_name: string;
  phone: string | null;
  email: string | null;
  vehicle_id: string | null;
  plate: string | null;
  make: string | null;
  model: string | null;
  year: number | null;
  distance_unit: DistanceUnit | null;
  current_km: number | null;
  last_odometer_at: Date | null;
  avg_daily_km: string | null;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * flow.md 3.3: one box for a plate, a phone or a name, always inside the garage and
 * paginated. A plate matches by prefix of plateNormalized; a phone by its ending (so
 * "03 123 456" finds +9613123456); a name anywhere in it (step 7.12). An empty box lists
 * every car, the most recently seen first (step 7.12). Each car carries its status
 * (car-status.ts). Runs in TenantDb, so RLS applies to every table it reads, `owners`
 * included (linked-only, database.md 6.6). Staff of one branch find only that branch's
 * customers and cars, by the name that branch gave them (flow.md 1.1).
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly db: TenantDb,
    private readonly systemSettings: SystemSettingsService,
    private readonly context: RequestContext,
  ) {}

  async search(query: SearchQuery): Promise<Paginated<SearchResult>> {
    const garageId = this.db.garageId;
    const q = query.q;
    const plate = normalizePlate(q);
    const digits = q.replace(/\D/g, '').replace(/^0+/, '');
    const byPhone = PHONE_LIKE.test(q) && digits.length >= MIN_PHONE_DIGITS;
    const byName = /\p{L}/u.test(q) && q.length >= MIN_NAME_CHARS;

    const plateMatch = plate
      ? Prisma.sql`(v."id" IS NOT NULL AND v."plate_normalized" LIKE ${`${escapeLike(plate)}%`})`
      : Prisma.sql`FALSE`;
    const branchId = this.context.actor?.branchId ?? null;
    const name = branchId ? Prisma.sql`COALESCE(cb."name", gc."name")` : Prisma.sql`gc."name"`;
    // A branch with its own file shows its own email, and the phone only if it has it.
    const email = branchId
      ? Prisma.sql`CASE WHEN cb."is_home" THEN gc."email" ELSE cb."email" END`
      : Prisma.sql`gc."email"`;
    const known = branchId
      ? Prisma.sql`CASE WHEN cb."is_home" THEN gc."phone_known" ELSE cb."phone_known" END`
      : Prisma.sql`gc."phone_known"`;
    const phone = Prisma.sql`CASE WHEN (${known}) THEN o."phone" END`;
    const phoneMatch = byPhone ? Prisma.sql`(${phone}) LIKE ${`%${digits}`}` : Prisma.sql`FALSE`;
    const emailMatch = q.includes('@')
      ? Prisma.sql`(${email}) ILIKE ${`%${escapeLike(q)}%`}`
      : Prisma.sql`FALSE`;
    const nameMatch = byName
      ? Prisma.sql`${name} ILIKE ${`%${escapeLike(q)}%`}`
      : Prisma.sql`FALSE`;
    const filter =
      q === ''
        ? Prisma.sql`TRUE`
        : Prisma.sql`(${plateMatch} OR ${phoneMatch} OR ${nameMatch} OR ${emailMatch})`;
    const customersOfBranch = branchId
      ? Prisma.sql`JOIN "customer_branches" cb
          ON cb."garage_id" = gc."garage_id" AND cb."garage_customer_id" = gc."id"
            AND cb."branch_id" = ${branchId}::uuid`
      : Prisma.empty;
    const carOfBranch = branchId
      ? Prisma.sql`AND EXISTS (
          SELECT 1 FROM "vehicle_branches" vb
          WHERE vb."garage_id" = v."garage_id" AND vb."vehicle_id" = v."id"
            AND vb."branch_id" = ${branchId}::uuid)`
      : Prisma.empty;
    const from = Prisma.sql`
      FROM "garage_customers" gc
      JOIN "owners" o ON o."id" = gc."owner_id"
      ${customersOfBranch}
      LEFT JOIN "vehicles" v
        ON v."garage_id" = gc."garage_id" AND v."garage_customer_id" = gc."id" AND v."deleted_at" IS NULL
        ${carOfBranch}
      WHERE gc."garage_id" = ${garageId}::uuid AND gc."deleted_at" IS NULL
        AND ${filter}`;
    const order =
      q === ''
        ? Prisma.sql`COALESCE(v."last_odometer_at", v."created_at", gc."created_at") DESC, gc."id", v."id"`
        : Prisma.sql`(v."plate_normalized" = ${plate}) DESC NULLS LAST, ${name}, v."plate_normalized"`;
    const { skip, take } = toSkipTake(query);
    const { defaultDailyKm } = await this.systemSettings.get();

    const [rows, counted, statuses] = await this.db.run(async (tx) => {
      const found = await tx.$queryRaw<Row[]>`
        SELECT gc."id" AS customer_id, ${name} AS customer_name, ${phone} AS phone,
               ${email} AS email,
               v."id" AS vehicle_id, v."plate", v."make", v."model", v."year",
               v."distance_unit"::text AS distance_unit, v."current_km",
               v."last_odometer_at", v."avg_daily_km"::text AS avg_daily_km
        ${from}
        ORDER BY ${order}
        LIMIT ${take} OFFSET ${skip}`;
      const total = await tx.$queryRaw<{ total: bigint }[]>`SELECT COUNT(*) AS total ${from}`;
      const cars = found.flatMap((r) =>
        r.vehicle_id === null
          ? []
          : [
              {
                id: r.vehicle_id,
                currentKm: r.current_km as number,
                lastOdometerAt: r.last_odometer_at,
                avgDailyKm: r.avg_daily_km,
              },
            ],
      );
      return [
        found,
        total,
        await carStatuses(tx, garageId, cars, defaultDailyKm, branchId),
      ] as const;
    });

    const items = rows.map((r): SearchResult => ({
      customer: { id: r.customer_id, name: r.customer_name, phone: r.phone, email: r.email },
      vehicle:
        r.vehicle_id === null
          ? null
          : {
              id: r.vehicle_id,
              plate: r.plate as string,
              make: r.make as string,
              model: r.model as string,
              year: r.year,
              distanceUnit: r.distance_unit as DistanceUnit,
              currentKm: r.current_km as number,
              status: statuses.get(r.vehicle_id) ?? 'NONE',
            },
    }));
    return paginated(items, Number(counted[0]?.total ?? 0), query);
  }
}
