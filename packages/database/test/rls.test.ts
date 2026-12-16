// Guard rails for tenant isolation at the database level (database.md section 6.5).
// Runs against the real local Postgres with the real roles.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from '../src/client';
import type { Prisma, PrismaClient } from '../src/generated/prisma/client';
import { TENANT_ROOT_TABLE, TENANT_TABLES } from '../src/tenant-tables';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (copy .env.example to .env)`);
  return value;
}

let app: PrismaClient;
let platform: PrismaClient;

beforeAll(() => {
  app = createPrismaClient(requireEnv('DATABASE_URL'));
  platform = createPrismaClient(requireEnv('PLATFORM_DATABASE_URL'));
});

afterAll(async () => {
  await app?.$disconnect();
  await platform?.$disconnect();
});

/** Runs `fn` as gearva_app inside a transaction with app.garage_id set, like the API will. */
function asGarage<T>(garageId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>) {
  return app.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.garage_id', ${garageId}, true)`;
    return fn(tx);
  });
}

describe('RLS coverage', () => {
  it('tenant-tables.ts lists exactly the tables that have a garage_id column', async () => {
    const rows = await platform.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'garage_id'`;
    const inDatabase = rows.map((r) => r.table_name).sort();
    expect(inDatabase).toEqual([...TENANT_TABLES].sort());
  });

  it('every tenant table has RLS enabled, forced, and a tenant_isolation policy', async () => {
    const tables = [TENANT_ROOT_TABLE, ...TENANT_TABLES];
    const rows = await platform.$queryRaw<
      { relname: string; enabled: boolean; forced: boolean; has_policy: boolean }[]
    >`
      SELECT c.relname,
             c.relrowsecurity AS enabled,
             c.relforcerowsecurity AS forced,
             EXISTS (SELECT 1 FROM pg_policies p
                     WHERE p.schemaname = 'public' AND p.tablename = c.relname
                       AND p.policyname = 'tenant_isolation') AS has_policy
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY(${tables})`;

    expect(rows).toHaveLength(tables.length);
    for (const row of rows) {
      expect(row, row.relname).toMatchObject({ enabled: true, forced: true, has_policy: true });
    }
  });

  it('every table with RLS lets gearva_platform in by policy, not only by BYPASSRLS', async () => {
    // database.md 6.1: Render may refuse BYPASSRLS, so the platform role must not need it.
    const rows = await platform.$queryRaw<{ relname: string; has_policy: boolean }[]>`
      SELECT c.relname,
             EXISTS (SELECT 1 FROM pg_policies p
                     WHERE p.schemaname = 'public' AND p.tablename = c.relname
                       AND p.policyname = 'platform_access'
                       AND p.roles = '{gearva_platform}'
                       AND p.qual = 'true' AND p.with_check = 'true') AS has_policy
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity`;

    expect(rows.length).toBeGreaterThan(TENANT_TABLES.length);
    for (const row of rows) expect(row, row.relname).toMatchObject({ has_policy: true });
  });
});

describe('Phase 5 platform tables', () => {
  it('gearva_app cannot touch them, except reading the system settings', async () => {
    for (const table of ['subscription_payments', 'admin_access_logs', 'garage_applications']) {
      await expect(app.$queryRawUnsafe(`SELECT 1 FROM "${table}" LIMIT 1`), table).rejects.toThrow(
        /permission denied/,
      );
    }
    await app.$queryRawUnsafe('SELECT 1 FROM "system_settings" LIMIT 1');
    await expect(
      app.$executeRawUnsafe(
        `INSERT INTO "system_settings" ("key", "value", "updated_at") VALUES ('x', '1', now())`,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('payments and access logs are append-only, even for gearva_platform', async () => {
    for (const table of ['subscription_payments', 'admin_access_logs']) {
      await expect(platform.$executeRawUnsafe(`DELETE FROM "${table}"`), table).rejects.toThrow(
        /permission denied/,
      );
      await expect(
        platform.$executeRawUnsafe(`UPDATE "${table}" SET "created_at" = now()`),
        table,
      ).rejects.toThrow(/permission denied/);
    }
  });
});

describe('RLS behavior', () => {
  const adminId = randomUUID();
  const garageA = randomUUID();
  const garageB = randomUUID();

  beforeAll(async () => {
    // gearva_platform bypasses RLS, like the admin module does.
    await platform.adminUser.create({
      data: {
        id: adminId,
        email: `rls-${adminId}@test.local`,
        passwordHash: 'x',
        name: 'RLS test',
        role: 'ADMIN',
      },
    });
    for (const id of [garageA, garageB]) {
      await platform.garage.create({
        data: {
          id,
          name: `Garage ${id}`,
          email: `${id}@test.local`,
          phone: '+9610000000',
          locationText: 'Test',
          defaultLocale: 'en',
          status: 'ACTIVE',
          createdByAdminId: adminId,
          branches: { create: { name: 'Main', code: 'BR1', isMain: true } },
        },
      });
    }
  });

  // No cleanup: the test database is recreated before every run (README section 8).

  it('without a tenant context, the app role sees nothing', async () => {
    expect(await app.garage.count({ where: { id: { in: [garageA, garageB] } } })).toBe(0);
    expect(await app.branch.count({ where: { garageId: { in: [garageA, garageB] } } })).toBe(0);
  });

  it('with garage A as context, the app role sees only garage A', async () => {
    const [garages, branches] = await asGarage(
      garageA,
      async (tx) =>
        [
          await tx.garage.findMany({ where: { id: { in: [garageA, garageB] } } }),
          await tx.branch.findMany({ where: { garageId: { in: [garageA, garageB] } } }),
        ] as const,
    );
    expect(garages.map((g) => g.id)).toEqual([garageA]);
    expect(branches.map((b) => b.garageId)).toEqual([garageA]);
  });

  it('garage A cannot write a row into garage B', async () => {
    await expect(
      asGarage(garageA, (tx) =>
        tx.branch.create({ data: { garageId: garageB, name: 'Sneaky', code: 'BR9' } }),
      ),
    ).rejects.toThrow();
  });

  it('garage A cannot update or delete garage B rows (they are invisible)', async () => {
    const result = await asGarage(garageA, async (tx) => ({
      updated: await tx.branch.updateMany({
        where: { garageId: garageB },
        data: { name: 'Hacked' },
      }),
      deleted: await tx.branch.deleteMany({ where: { garageId: garageB } }),
    }));
    expect(result.updated.count).toBe(0);
    expect(result.deleted.count).toBe(0);
  });

  it('the app role cannot update or delete audit rows', async () => {
    await expect(
      asGarage(garageA, (tx) => tx.$executeRaw`UPDATE audit_logs SET action = 'x'`),
    ).rejects.toThrow(/permission denied/);
    await expect(asGarage(garageA, (tx) => tx.$executeRaw`DELETE FROM audit_logs`)).rejects.toThrow(
      /permission denied/,
    );
  });
});

// Phase 2 (step 2.1): owners, global service types, garage-scoped foreign keys, and the
// "never deleted" grants (database.md 4.3, 4.4, 6.6).
describe('Phase 2 tables', () => {
  const adminId = randomUUID();
  const garageA = randomUUID();
  const garageB = randomUUID();
  /** A fresh valid E.164 number (Lebanese mobile range 70). */
  const newPhone = () => `+96170${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;

  const ownerIdFor = (garageId: string, phone: string) =>
    asGarage(garageId, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT find_or_create_owner(${phone}, NULL, 'Test Owner', 'en') AS id`;
      return rows[0]?.id as string;
    });

  beforeAll(async () => {
    await platform.adminUser.create({
      data: {
        id: adminId,
        email: `p2-${adminId}@test.local`,
        passwordHash: 'x',
        name: 'P2',
        role: 'ADMIN',
      },
    });
    for (const id of [garageA, garageB]) {
      await platform.garage.create({
        data: {
          id,
          name: `Garage ${id}`,
          email: `${id}@test.local`,
          phone: '+9611000000',
          locationText: 'Test',
          defaultLocale: 'en',
          status: 'ACTIVE',
          createdByAdminId: adminId,
        },
      });
    }
  });

  describe('owners (linked-only access)', () => {
    it('find_or_create_owner returns one id per phone, from any garage', async () => {
      const phone = newPhone();
      const first = await ownerIdFor(garageA, phone);
      expect(first).toMatch(/^[0-9a-f-]{36}$/);
      // UUID v7: the version nibble is 7.
      expect(first[14]).toBe('7');
      expect(await ownerIdFor(garageA, phone)).toBe(first);
      expect(await ownerIdFor(garageB, phone)).toBe(first);
    });

    it('it refuses bad input and needs a tenant context', async () => {
      await expect(ownerIdFor(garageA, '03123456')).rejects.toThrow(/E\.164/);
      await expect(
        app.$queryRaw`SELECT find_or_create_owner(${newPhone()}, NULL, 'X', 'en')`,
      ).rejects.toThrow(/tenant context/);
    });

    it('one id per email for someone without a phone, and a phone joins them (step 7.23)', async () => {
      const email = `e${Date.now()}@test.local`;
      const phone = newPhone();
      const find = (garageId: string, p: string | null, e: string | null) =>
        asGarage(
          garageId,
          async (tx) =>
            (
              await tx.$queryRaw<{ id: string }[]>`
                SELECT find_or_create_owner(${p}::text, ${e}::text, 'By email', 'en') AS id`
            )[0]!.id,
        );
      const id = await find(garageA, null, email);
      expect(await find(garageB, null, email)).toBe(id);
      expect(await find(garageB, phone, email)).toBe(id);
      expect(await find(garageA, phone, null)).toBe(id);
      // Someone else with the same email is another person.
      expect(await find(garageA, newPhone(), email)).not.toBe(id);
      await expect(find(garageA, null, null)).rejects.toThrow(/phone or an email/);
      await expect(find(garageA, null, 'Upper@test.local')).rejects.toThrow(/lower case/);
    });

    it('set_owner_contact works only on the garage’s own customers', async () => {
      const ownerId = await ownerIdFor(garageA, newPhone());
      const set = (garageId: string) =>
        asGarage(
          garageId,
          (tx) =>
            tx.$queryRaw`SELECT set_owner_contact(${ownerId}::uuid, NULL, 'x@test.local', NULL)`,
        );
      await expect(set(garageA)).rejects.toThrow(/not a customer of this garage/);
      await expect(
        app.$queryRaw`SELECT set_owner_contact(${ownerId}::uuid, NULL, NULL, NULL)`,
      ).rejects.toThrow(/tenant context/);
    });

    it('a garage sees an owner only once it has them as a customer', async () => {
      const ownerId = await ownerIdFor(garageA, newPhone());
      const seen = (garageId: string) =>
        asGarage(garageId, (tx) => tx.owner.count({ where: { id: ownerId } }));
      expect(await seen(garageA)).toBe(0);

      await asGarage(garageA, (tx) =>
        tx.garageCustomer.create({ data: { garageId: garageA, ownerId, name: 'Customer A' } }),
      );
      expect(await seen(garageA)).toBe(1);
      expect(await seen(garageB)).toBe(0);
      // And never all owners: without a context nothing at all.
      expect(await app.owner.count()).toBe(0);
    });

    it('garage code cannot write owners directly', async () => {
      await expect(
        asGarage(garageA, (tx) =>
          tx.owner.create({ data: { phone: newPhone(), name: 'Direct', locale: 'en' } }),
        ),
      ).rejects.toThrow(/permission denied/);
    });
  });

  // Step 6.2 (database.md 6.4): the owner app's context, app.owner_id without a garage.
  describe('owner context (owner_* policies)', () => {
    let ownerX: string;
    let ownerY: string;
    let xAtA: string;

    const asOwner = <T>(ownerId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
      app.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.owner_id', ${ownerId}, true)`;
        return fn(tx);
      });

    beforeAll(async () => {
      ownerX = await ownerIdFor(garageA, newPhone());
      ownerY = await ownerIdFor(garageA, newPhone());
      // X: customer of A and B. Y: customer of A only.
      xAtA = (
        await asGarage(garageA, (tx) =>
          tx.garageCustomer.create({ data: { garageId: garageA, ownerId: ownerX, name: 'X' } }),
        )
      ).id;
      await asGarage(garageB, (tx) =>
        tx.garageCustomer.create({ data: { garageId: garageB, ownerId: ownerX, name: 'X' } }),
      );
      await asGarage(garageA, (tx) =>
        tx.garageCustomer.create({ data: { garageId: garageA, ownerId: ownerY, name: 'Y' } }),
      );
    });

    it('an owner sees their own account, customer rows and garages, nothing else', async () => {
      const seen = await asOwner(ownerX, async (tx) => ({
        owners: (await tx.owner.findMany()).map((o) => o.id),
        customers: (await tx.garageCustomer.findMany()).map((c) => c.ownerId),
        garages: (await tx.garage.findMany()).map((g) => g.id).sort(),
        settings: await tx.garageSettings.count(),
        vehicles: await tx.vehicle.count(),
      }));
      expect(seen.owners).toEqual([ownerX]);
      expect(seen.customers).toEqual([ownerX, ownerX]);
      expect(seen.garages).toEqual([garageA, garageB].sort());
      // These garages were made without settings rows; cars come with step 6.3.
      expect(seen.settings).toBe(0);
      expect(seen.vehicles).toBe(0);
    });

    it('an owner changes only their own preferences, nothing else, and never another row', async () => {
      await asOwner(ownerX, (tx) =>
        tx.garageCustomer.update({ where: { id: xAtA }, data: { marketingOptOut: true } }),
      );
      expect(
        (await platform.garageCustomer.findUniqueOrThrow({ where: { id: xAtA } })).marketingOptOut,
      ).toBe(true);

      await expect(
        asOwner(ownerX, (tx) =>
          tx.garageCustomer.update({ where: { id: xAtA }, data: { name: 'Renamed' } }),
        ),
      ).rejects.toThrow(/only their reminder and offer preferences/);
      // Y's row is invisible to X, so nothing is updated.
      const changed = await asOwner(ownerX, (tx) =>
        tx.garageCustomer.updateMany({
          where: { ownerId: ownerY },
          data: { remindersOptOut: true },
        }),
      );
      expect(changed.count).toBe(0);
      // Owners still cannot write their own account row (the platform role does).
      await expect(
        asOwner(ownerX, (tx) => tx.owner.update({ where: { id: ownerX }, data: { locale: 'ar' } })),
      ).rejects.toThrow(/permission denied/);
    });

    it('step 6.3: an owner reads their own cars only, and cannot change them', async () => {
      const yAtA = await asGarage(garageA, (tx) =>
        tx.garageCustomer.findFirstOrThrow({ where: { ownerId: ownerY } }),
      );
      const car = (garageCustomerId: string, ownerId: string, plate: string) =>
        asGarage(garageA, (tx) =>
          tx.vehicle.create({
            data: {
              garageId: garageA,
              garageCustomerId,
              ownerId,
              plate,
              plateNormalized: plate,
              make: 'Kia',
              model: 'Rio',
              currentKm: 1000,
            },
          }),
        );
      const xCar = await car(xAtA, ownerX, `X${randomUUID().slice(0, 6)}`);
      await car(yAtA.id, ownerY, `Y${randomUUID().slice(0, 6)}`);

      const seen = await asOwner(ownerX, (tx) => tx.vehicle.findMany());
      expect(seen.map((v) => v.id)).toEqual([xCar.id]);
      const changed = await asOwner(ownerX, (tx) =>
        tx.vehicle.updateMany({ where: { id: xCar.id }, data: { make: 'Hacked' } }),
      );
      expect(changed.count).toBe(0);
    });

    it('step 6.4: an owner sees their in-app rows only, and may only mark them read', async () => {
      const row = (channel: 'IN_APP' | 'EMAIL', ownerId: string) =>
        platform.notification.create({
          data: {
            garageId: garageA,
            ownerId,
            channel,
            type: 'SERVICE_REMINDER',
            template: 'service-reminder',
            locale: 'en',
            recipient: 'x',
            payload: {},
            status: 'SENT',
            dedupeKey: `RLS:${randomUUID()}`,
          },
        });
      const inApp = await row('IN_APP', ownerX);
      await row('EMAIL', ownerX);
      await row('IN_APP', ownerY);

      const seen = await asOwner(ownerX, (tx) => tx.notification.findMany());
      expect(seen.map((n) => n.id)).toEqual([inApp.id]);
      await asOwner(ownerX, (tx) =>
        tx.notification.update({ where: { id: inApp.id }, data: { readAt: new Date() } }),
      );
      await expect(
        asOwner(ownerX, (tx) =>
          tx.notification.update({ where: { id: inApp.id }, data: { status: 'FAILED' } }),
        ),
      ).rejects.toThrow(/only mark their notifications read/);
    });

    it('a garage context still sees only its own customers', async () => {
      const rows = await asGarage(garageB, (tx) => tx.garageCustomer.findMany());
      const owners = rows.map((c) => c.ownerId);
      expect(owners).toContain(ownerX);
      expect(owners).not.toContain(ownerY);
      expect(rows.every((c) => c.garageId === garageB)).toBe(true);
    });
  });

  describe('service_types (global defaults + garage overrides)', () => {
    const code = `T_${randomUUID().slice(0, 8)}`;
    let globalId: string;

    beforeAll(async () => {
      const base = { code, nameAr: 'اختبار', nameEn: 'Test', defaultIntervalKm: 5000 };
      // Inactive: the API tests run at the same time on the same test database and list
      // the active global types; an extra one would appear in every garage.
      globalId = (await platform.serviceType.create({ data: { ...base, isActive: false } })).id;
      await platform.serviceType.create({
        data: { ...base, garageId: garageA, defaultIntervalKm: 7000 },
      });
      await platform.serviceType.create({
        data: { ...base, garageId: garageB, defaultIntervalKm: 9000 },
      });
    });

    it("a garage reads the global row and its own override, never another garage's", async () => {
      const rows = await asGarage(garageA, (tx) =>
        tx.serviceType.findMany({ where: { code }, orderBy: { defaultIntervalKm: 'asc' } }),
      );
      expect(rows.map((r) => [r.garageId, r.defaultIntervalKm])).toEqual([
        [null, 5000],
        [garageA, 7000],
      ]);
    });

    it('a garage cannot change or add global rows', async () => {
      const updated = await asGarage(garageA, (tx) =>
        tx.serviceType.updateMany({ where: { id: globalId }, data: { defaultIntervalKm: 1 } }),
      );
      expect(updated.count).toBe(0);
      await expect(
        asGarage(garageA, (tx) =>
          tx.serviceType.create({ data: { code: `${code}_2`, nameAr: 'x', nameEn: 'x' } }),
        ),
      ).rejects.toThrow();
    });

    it('a code is unique among global rows', async () => {
      await expect(
        platform.serviceType.create({ data: { code, nameAr: 'x', nameEn: 'x' } }),
      ).rejects.toThrow(/Unique constraint/);
    });
  });

  describe('garage-scoped foreign keys', () => {
    it("a row of garage A can never point to garage B's customer", async () => {
      const ownerId = await ownerIdFor(garageB, newPhone());
      const customerB = await asGarage(garageB, (tx) =>
        tx.garageCustomer.create({ data: { garageId: garageB, ownerId, name: 'Customer B' } }),
      );
      // Even through the platform role (no RLS), the database refuses the cross link.
      await expect(
        platform.vehicle.create({
          data: {
            garageId: garageA,
            garageCustomerId: customerB.id,
            ownerId,
            plate: 'B 123',
            plateNormalized: 'B123',
            make: 'Kia',
            model: 'Rio',
            currentKm: 1000,
          },
        }),
      ).rejects.toThrow(/Foreign key constraint/);
    });

    it('a plate is unique per garage among cars that are not deleted', async () => {
      const ownerId = await ownerIdFor(garageA, newPhone());
      const customer = await asGarage(garageA, (tx) =>
        tx.garageCustomer.create({ data: { garageId: garageA, ownerId, name: 'Plates' } }),
      );
      const car = {
        garageId: garageA,
        garageCustomerId: customer.id,
        ownerId,
        plate: 'P 1',
        plateNormalized: `P${randomUUID().slice(0, 6).toUpperCase()}`,
        make: 'Kia',
        model: 'Rio',
        currentKm: 0,
      };
      const first = await asGarage(garageA, (tx) => tx.vehicle.create({ data: car }));
      await expect(asGarage(garageA, (tx) => tx.vehicle.create({ data: car }))).rejects.toThrow();
      // After a soft delete the plate can be used again.
      await asGarage(garageA, (tx) =>
        tx.vehicle.update({ where: { id: first.id }, data: { deletedAt: new Date() } }),
      );
      await asGarage(garageA, (tx) => tx.vehicle.create({ data: car }));
      // Negative odometer is refused by a CHECK constraint.
      await expect(
        asGarage(garageA, (tx) =>
          tx.vehicle.create({ data: { ...car, plateNormalized: 'NEG1', currentKm: -1 } }),
        ),
      ).rejects.toThrow();
    });
  });

  it('records, visits, customers and vehicles are never deleted by the app role', async () => {
    for (const table of [
      'garage_customers',
      'vehicles',
      'visits',
      'service_records',
      'reminders',
    ]) {
      await expect(
        asGarage(garageA, (tx) => tx.$executeRawUnsafe(`DELETE FROM "${table}"`)),
        table,
      ).rejects.toThrow(/permission denied/);
    }
  });
});

describe('Phase 3 tables', () => {
  const adminId = randomUUID();
  const garageA = randomUUID();
  const garageB = randomUUID();
  const branchA = randomUUID();
  const branchB = randomUUID();
  const staffA = randomUUID();
  let invoiceSeq = 0;

  /** A visit in garage A, plus the fields every invoice of it needs. */
  async function newInvoiceData() {
    const phone = `+96171${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
    return asGarage(garageA, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT find_or_create_owner(${phone}, NULL, 'Invoice Owner', 'en') AS id`;
      const ownerId = rows[0]?.id as string;
      const customer = await tx.garageCustomer.create({
        data: { garageId: garageA, ownerId, name: 'Invoice Owner' },
      });
      const vehicle = await tx.vehicle.create({
        data: {
          garageId: garageA,
          garageCustomerId: customer.id,
          ownerId,
          plate: 'I 1',
          plateNormalized: `I${randomUUID().slice(0, 8).toUpperCase()}`,
          make: 'Kia',
          model: 'Rio',
          currentKm: 1000,
        },
      });
      const visit = await tx.visit.create({
        data: {
          garageId: garageA,
          branchId: branchA,
          vehicleId: vehicle.id,
          garageCustomerId: customer.id,
          ownerId,
          mechanicId: staffA,
          odometerKm: 1000,
        },
      });
      return {
        garageId: garageA,
        branchId: branchA,
        visitId: visit.id,
        garageCustomerId: customer.id,
        ownerId,
        vehicleId: vehicle.id,
        issuedAt: new Date(),
        locale: 'en',
        subtotalCents: 1000,
        totalCents: 1000,
        remainingCents: 1000,
        customerSnapshot: {},
        vehicleSnapshot: {},
        garageSnapshot: {},
        createdById: staffA,
      };
    });
  }

  function numbered() {
    invoiceSeq += 1;
    return { number: `BR1-2026-${invoiceSeq}`, seq: invoiceSeq, year: 2026 };
  }

  beforeAll(async () => {
    await platform.adminUser.create({
      data: {
        id: adminId,
        email: `p3-${adminId}@test.local`,
        passwordHash: 'x',
        name: 'P3',
        role: 'ADMIN',
      },
    });
    for (const [id, branchId] of [
      [garageA, branchA],
      [garageB, branchB],
    ] as const) {
      await platform.garage.create({
        data: {
          id,
          name: `Garage ${id}`,
          email: `${id}@test.local`,
          phone: '+9611000000',
          locationText: 'Test',
          defaultLocale: 'en',
          status: 'ACTIVE',
          createdByAdminId: adminId,
          branches: { create: { id: branchId, name: 'Main', code: 'BR1', isMain: true } },
        },
      });
    }
    await platform.user.create({
      data: {
        id: staffA,
        garageId: garageA,
        email: `p3-${staffA}@test.local`,
        name: 'Staff',
        role: 'OWNER',
        locale: 'en',
      },
    });
  });

  it('a visit has one active invoice; a cancelled one allows the reissue', async () => {
    const data = await newInvoiceData();
    const first = await asGarage(garageA, (tx) =>
      tx.invoice.create({ data: { ...data, ...numbered() } }),
    );
    await expect(
      asGarage(garageA, (tx) => tx.invoice.create({ data: { ...data, ...numbered() } })),
    ).rejects.toThrow();
    await asGarage(garageA, (tx) =>
      tx.invoice.update({
        where: { id: first.id },
        data: { status: 'CANCELLED', cancelReason: 'Typed the wrong price' },
      }),
    );
    await asGarage(garageA, (tx) =>
      tx.invoice.create({ data: { ...data, ...numbered(), replacesInvoiceId: first.id } }),
    );
  });

  it('an invoice number is used once per branch and year', async () => {
    const data = await newInvoiceData();
    const other = await newInvoiceData();
    const number = numbered();
    await asGarage(garageA, (tx) => tx.invoice.create({ data: { ...data, ...number } }));
    await expect(
      asGarage(garageA, (tx) =>
        tx.invoice.create({ data: { ...other, ...number, number: 'DIFFERENT-TEXT' } }),
      ),
    ).rejects.toThrow();
  });

  it('the database refuses totals that do not add up', async () => {
    const data = await newInvoiceData();
    const bad: Record<string, unknown>[] = [
      { totalCents: 900, remainingCents: 900 }, // not subtotal - discount + vat
      { remainingCents: 999 }, // not total - paid
      { paidCents: 1100, remainingCents: -100 }, // paid more than the total
      { discountCents: 1100, totalCents: -100, remainingCents: -100 }, // negative total
      { discountType: 'PERCENT', discountValue: 101 }, // more than 100%
      { status: 'CANCELLED' }, // cancelled with no reason
    ];
    for (const fields of bad) {
      await expect(
        asGarage(garageA, (tx) =>
          tx.invoice.create({ data: { ...data, ...numbered(), ...fields } as never }),
        ),
        JSON.stringify(fields),
      ).rejects.toThrow();
    }
  });

  it('payments are positive and append-only; invoices are never deleted', async () => {
    const data = await newInvoiceData();
    const invoice = await asGarage(garageA, (tx) =>
      tx.invoice.create({ data: { ...data, ...numbered() } }),
    );
    const payment = {
      garageId: garageA,
      invoiceId: invoice.id,
      method: 'CASH' as const,
      paidAt: new Date(),
      receivedById: staffA,
    };
    await expect(
      asGarage(garageA, (tx) => tx.payment.create({ data: { ...payment, amountCents: 0 } })),
    ).rejects.toThrow();
    await asGarage(garageA, (tx) => tx.payment.create({ data: { ...payment, amountCents: 100 } }));
    for (const sql of [
      'UPDATE "payments" SET "amount_cents" = 1',
      'DELETE FROM "payments"',
      'DELETE FROM "invoices"',
      'DELETE FROM "invoice_counters"',
      'DELETE FROM "offers"',
    ]) {
      await expect(
        asGarage(garageA, (tx) => tx.$executeRawUnsafe(sql)),
        sql,
      ).rejects.toThrow(/permission denied/);
    }
  });

  it("a garage cannot see or point to another garage's invoice", async () => {
    const data = await newInvoiceData();
    const invoice = await asGarage(garageA, (tx) =>
      tx.invoice.create({ data: { ...data, ...numbered() } }),
    );
    expect(
      await asGarage(garageB, (tx) => tx.invoice.findUnique({ where: { id: invoice.id } })),
    ).toBeNull();
    await expect(
      platform.payment.create({
        data: {
          garageId: garageB,
          invoiceId: invoice.id,
          amountCents: 100,
          method: 'CASH',
          paidAt: new Date(),
          receivedById: staffA,
        },
      }),
    ).rejects.toThrow(/Foreign key constraint/);
  });

  it('the invoice counter counts up per branch and year and stays per garage', async () => {
    const next = (garageId: string, branchId: string) =>
      asGarage(garageId, async (tx) => {
        const rows = await tx.$queryRaw<{ last_number: number }[]>`
          INSERT INTO invoice_counters (branch_id, year, garage_id, last_number)
          VALUES (${branchId}::uuid, 2031, ${garageId}::uuid, 1)
          ON CONFLICT (branch_id, year)
          DO UPDATE SET last_number = invoice_counters.last_number + 1
          RETURNING last_number`;
        return rows[0]?.last_number;
      });
    expect(await next(garageA, branchA)).toBe(1);
    expect(await next(garageA, branchA)).toBe(2);
    expect(await next(garageB, branchB)).toBe(1);
    // A counter row of garage A is out of reach for garage B.
    await expect(next(garageB, branchA)).rejects.toThrow();
  });
});
