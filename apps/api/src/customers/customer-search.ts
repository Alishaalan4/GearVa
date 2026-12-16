import { normalizePlate } from '@gearva/contracts';
import { Prisma, type TenantTx } from '@gearva/database';

/** A phone matches from this many digits, so "12" never lists half the garage. */
const MIN_PHONE_DIGITS = 4;
/** Names, emails, cars and the middle of a plate match from this many characters. */
const MIN_CHARS = 2;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** What staff see a car called, for the search: "toyota corolla 2018". */
export function carText(car: { make: string; model: string; year: number | null }): string {
  return [car.make, car.model, car.year].filter(Boolean).join(' ').toLowerCase();
}

/** Whether the typed text is about this car (its plate, make, model or year). */
export function carMatches(
  q: string,
  car: { plateNormalized: string; make: string; model: string; year: number | null },
): boolean {
  if (q.length < MIN_CHARS) return false;
  const plate = normalizePlate(q);
  return (
    (plate.length >= MIN_CHARS && car.plateNormalized.includes(plate)) ||
    carText(car).includes(q.toLowerCase())
  );
}

/**
 * flow.md 3.3 (step 7.30): one box for a name, a phone, an email, a plate or a car, any
 * part of it, always inside the garage and paginated. Returns the ids of one page of
 * customers: the exact plate first, then the most recently seen. Staff of one branch
 * (`ownBranchId`) search only their branch's customers and cars, by the name, email and
 * phone their branch has (flow.md 1.1). Runs in the tenant transaction, so RLS applies to
 * every table, `owners` included (linked only, database.md 6.6).
 */
export async function findCustomerIds(
  tx: TenantTx,
  input: {
    garageId: string;
    ownBranchId: string | null;
    /** only this branch's customers, for people of all branches */
    inBranchId?: string;
    q: string;
    skip: number;
    take: number;
  },
): Promise<{ ids: string[]; total: number }> {
  const { garageId, ownBranchId, inBranchId, q, skip, take } = input;
  const plate = normalizePlate(q);
  const digits = q.replace(/\D/g, '').replace(/^0+/, '');
  const any = `%${escapeLike(q)}%`;

  // A branch with its own file has its own name and email, and the phone only if it has it.
  const name = ownBranchId ? Prisma.sql`COALESCE(cb."name", gc."name")` : Prisma.sql`gc."name"`;
  const email = ownBranchId
    ? Prisma.sql`CASE WHEN cb."is_home" THEN gc."email" ELSE cb."email" END`
    : Prisma.sql`gc."email"`;
  const phoneKnown = ownBranchId
    ? Prisma.sql`CASE WHEN cb."is_home" THEN gc."phone_known" ELSE cb."phone_known" END`
    : Prisma.sql`gc."phone_known"`;
  const ownLink = ownBranchId
    ? Prisma.sql`JOIN "customer_branches" cb
        ON cb."garage_id" = gc."garage_id" AND cb."garage_customer_id" = gc."id"
          AND cb."branch_id" = ${ownBranchId}::uuid`
    : Prisma.empty;
  const inBranch =
    !ownBranchId && inBranchId
      ? Prisma.sql`AND EXISTS (
          SELECT 1 FROM "customer_branches" fb
          WHERE fb."garage_id" = gc."garage_id" AND fb."garage_customer_id" = gc."id"
            AND fb."branch_id" = ${inBranchId}::uuid)`
      : Prisma.empty;
  const cars = Prisma.sql`"vehicles" v
    WHERE v."garage_id" = gc."garage_id" AND v."garage_customer_id" = gc."id"
      AND v."deleted_at" IS NULL
      ${
        ownBranchId
          ? Prisma.sql`AND EXISTS (
              SELECT 1 FROM "vehicle_branches" vb
              WHERE vb."garage_id" = v."garage_id" AND vb."vehicle_id" = v."id"
                AND vb."branch_id" = ${ownBranchId}::uuid)`
          : Prisma.empty
      }`;

  const matches: Prisma.Sql[] = [];
  if (q.length >= MIN_CHARS) {
    matches.push(Prisma.sql`${name} ILIKE ${any}`, Prisma.sql`(${email}) ILIKE ${any}`);
    matches.push(Prisma.sql`EXISTS (SELECT 1 FROM ${cars}
      AND concat_ws(' ', v."make", v."model", v."year"::text) ILIKE ${any})`);
  }
  if (plate.length > 0) {
    // One character finds plates that begin with it; more, any part of the plate.
    const part = `${plate.length >= MIN_CHARS ? '%' : ''}${escapeLike(plate)}%`;
    matches.push(Prisma.sql`EXISTS (SELECT 1 FROM ${cars} AND v."plate_normalized" LIKE ${part})`);
  }
  // Only when the text is a number: "Villa 70999" is not a phone.
  if (digits.length >= MIN_PHONE_DIGITS && !/\p{L}/u.test(q)) {
    matches.push(Prisma.sql`((${phoneKnown}) AND o."phone" LIKE ${`%${digits}%`})`);
  }
  const filter =
    q === ''
      ? Prisma.sql`TRUE`
      : matches.length > 0
        ? Prisma.sql`(${Prisma.join(matches, ' OR ')})`
        : Prisma.sql`FALSE`;

  const from = Prisma.sql`
    FROM "garage_customers" gc
    JOIN "owners" o ON o."id" = gc."owner_id"
    ${ownLink}
    WHERE gc."garage_id" = ${garageId}::uuid AND gc."deleted_at" IS NULL
      ${inBranch} AND ${filter}`;
  const exactPlate = plate
    ? Prisma.sql`EXISTS (SELECT 1 FROM ${cars} AND v."plate_normalized" = ${plate}) DESC,`
    : Prisma.empty;

  const found = await tx.$queryRaw<{ id: string }[]>`
    SELECT gc."id" ${from}
    ORDER BY ${exactPlate}
      GREATEST(gc."created_at",
        (SELECT MAX(COALESCE(v."last_odometer_at", v."created_at")) FROM ${cars})) DESC,
      gc."id" DESC
    LIMIT ${take} OFFSET ${skip}`;
  const counted = await tx.$queryRaw<{ total: bigint }[]>`SELECT COUNT(*) AS total ${from}`;
  return { ids: found.map((r) => r.id), total: Number(counted[0]?.total ?? 0) };
}
