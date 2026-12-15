// npm run demo:cars -w @gearva/database -- <garage staff email> [--remove]
//
// Step 7.12: sample customers and cars in one garage, to try the car status (Overdue,
// Due soon, OK, No services) on the search page and the reminders. Each car has one
// finished oil change 90 days ago and its reminder, set so the statuses come out as
// listed below with the garage's lead (500 km by default). The customers have no email,
// so their due reminders wait on the WhatsApp list; nothing is sent to anyone. Their
// phones are in +961 70 999 00x, and their notes say GEARVA_DEMO.
//
// --remove takes them away again, as the app deletes a customer: the customers and cars
// are hidden (deleted_at) and their reminders cancelled. Adding again brings them back.
// Runs with PLATFORM_DATABASE_URL (from .env locally, or the server's environment).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createPrismaClient } from '../client';
import type { PrismaClient } from '../generated/prisma/client';

const envFile = join(__dirname, '../../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const MARK = 'GEARVA_DEMO';
const DAY_MS = 86_400_000;
/** The visit was 90 days ago; the car drives this many km a day since. */
const DAYS_AGO = 90;
const DAILY_KM = 30;

interface DemoCar {
  name: string;
  phone: string;
  plate: string;
  make: string;
  model: string;
  year: number;
  /** odometer at the visit */
  km: number;
  /** next oil change, km after today's estimate (visit km + 90 x 30); null = no service */
  dueIn: number | null;
}

// Expected: OK, Due soon, Due soon, Overdue, OK, No services.
const CARS: DemoCar[] = [
  {
    name: 'Karim Haddad',
    phone: '+96170999001',
    plate: 'A 123456',
    make: 'Toyota',
    model: 'Corolla',
    year: 2020,
    km: 5_500,
    dueIn: 3_000,
  },
  {
    name: 'Karim Haddad',
    phone: '+96170999001',
    plate: 'B 220011',
    make: 'Honda',
    model: 'Civic',
    year: 2015,
    km: 85_000,
    dueIn: 200,
  },
  {
    name: 'Rima Saad',
    phone: '+96170999002',
    plate: 'B 884201',
    make: 'Kia',
    model: 'Rio',
    year: 2019,
    km: 24_200,
    dueIn: 350,
  },
  {
    name: 'Najib Khoury',
    phone: '+96170999003',
    plate: 'C 310977',
    make: 'Hyundai',
    model: 'Tucson',
    year: 2017,
    km: 61_200,
    dueIn: -800,
  },
  {
    name: 'Layla Mansour',
    phone: '+96170999004',
    plate: 'A 556120',
    make: 'Nissan',
    model: 'Sunny',
    year: 2018,
    km: 48_000,
    dueIn: 4_000,
  },
  {
    name: 'Omar Fares',
    phone: '+96170999005',
    plate: 'D 400400',
    make: 'Mazda',
    model: '3',
    year: 2021,
    km: 12_000,
    dueIn: null,
  },
];

const normalizePlate = (plate: string) => plate.toUpperCase().replace(/[\s-]/g, '');

/**
 * Removes the demo the way the app removes a customer: the customers and cars are marked
 * deleted (hidden everywhere) and their reminders cancelled. The app's database roles may
 * not delete visits or reminders, and the history stays consistent.
 */
async function remove(db: PrismaClient, garageId: string): Promise<void> {
  const customers = await db.garageCustomer.findMany({
    where: { garageId, notes: MARK, deletedAt: null },
  });
  const ids = customers.map((c) => c.id);
  const now = new Date();
  const [reminders, vehicles] = await db.$transaction([
    db.reminder.updateMany({
      where: {
        garageId,
        vehicle: { garageCustomerId: { in: ids } },
        status: { in: ['ACTIVE', 'SENT'] },
      },
      data: { status: 'CANCELLED' },
    }),
    db.vehicle.updateMany({
      where: { garageId, garageCustomerId: { in: ids }, deletedAt: null },
      data: { deletedAt: now },
    }),
    db.garageCustomer.updateMany({ where: { id: { in: ids } }, data: { deletedAt: now } }),
  ]);
  console.log(
    `Removed ${ids.length} demo customers and ${vehicles.count} cars (${reminders.count} reminders cancelled).`,
  );
}

async function add(db: PrismaClient, garageId: string, staffId: string): Promise<void> {
  if (await db.garageCustomer.count({ where: { garageId, notes: MARK, deletedAt: null } })) {
    console.log('The demo cars are already there. Run with --remove first to start again.');
    return;
  }
  const branch = await db.branch.findFirstOrThrow({ where: { garageId, isMain: true } });
  const oil = await db.serviceType.findFirstOrThrow({
    where: { garageId: null, code: 'OIL_CHANGE' },
  });
  const visitAt = new Date(Date.now() - DAYS_AGO * DAY_MS);

  await db.$transaction(async (tx) => {
    const customerOf = new Map<string, { id: string; ownerId: string }>();
    for (const c of CARS) {
      let customer = customerOf.get(c.phone);
      if (!customer) {
        const owner = await tx.owner.upsert({
          where: { phone: c.phone },
          update: {},
          create: { phone: c.phone, name: c.name, locale: 'en' },
        });
        // A demo customer removed earlier comes back (one customer per phone per garage).
        const gc = await tx.garageCustomer.upsert({
          where: { garageId_ownerId: { garageId, ownerId: owner.id } },
          update: { deletedAt: null, name: c.name, notes: MARK },
          create: { garageId, ownerId: owner.id, name: c.name, notes: MARK },
        });
        await tx.customerBranch.createMany({
          data: [{ garageId, garageCustomerId: gc.id, branchId: branch.id, isHome: true }],
          skipDuplicates: true,
        });
        customer = { id: gc.id, ownerId: owner.id };
        customerOf.set(c.phone, customer);
      }
      const vehicle = await tx.vehicle.create({
        data: {
          garageId,
          garageCustomerId: customer.id,
          ownerId: customer.ownerId,
          plate: c.plate,
          plateNormalized: normalizePlate(c.plate),
          make: c.make,
          model: c.model,
          year: c.year,
          currentKm: c.km,
          lastOdometerAt: visitAt,
          avgDailyKm: DAILY_KM,
        },
      });
      await tx.vehicleBranch.create({
        data: { garageId, vehicleId: vehicle.id, branchId: branch.id, isHome: true },
      });
      if (c.dueIn === null) continue;

      const nextDueKm = c.km + DAYS_AGO * DAILY_KM + c.dueIn;
      const visit = await tx.visit.create({
        data: {
          garageId,
          branchId: branch.id,
          vehicleId: vehicle.id,
          garageCustomerId: customer.id,
          ownerId: customer.ownerId,
          mechanicId: staffId,
          status: 'DONE',
          odometerKm: c.km,
          openedAt: visitAt,
          finishedAt: visitAt,
        },
      });
      const record = await tx.serviceRecord.create({
        data: {
          garageId,
          branchId: branch.id,
          visitId: visit.id,
          vehicleId: vehicle.id,
          ownerId: customer.ownerId,
          serviceTypeId: oil.id,
          performedAt: visitAt,
          odometerKm: c.km,
          unitPriceCents: 4000,
          totalCents: 4000,
          mechanicId: staffId,
          nextDueKm,
        },
      });
      await tx.reminder.create({
        data: {
          garageId,
          vehicleId: vehicle.id,
          ownerId: customer.ownerId,
          serviceTypeId: oil.id,
          sourceRecordId: record.id,
          kind: 'SERVICE_DUE',
          nextDueKm,
        },
      });
    }
  });
  console.log(
    `Added ${CARS.length} demo cars. Expected: A 123456 OK, B 220011 Due soon, B 884201 Due soon, ` +
      'C 310977 Overdue, A 556120 OK, D 400400 No services.',
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const email = args
    .find((a) => !a.startsWith('--'))
    ?.trim()
    .toLowerCase();
  if (!email) {
    throw new Error(
      'Usage: npm run demo:cars -w @gearva/database -- <garage staff email> [--remove]',
    );
  }
  const removing = args.includes('--remove');
  const url = process.env.PLATFORM_DATABASE_URL;
  if (!url) throw new Error('PLATFORM_DATABASE_URL is not set');

  const db = createPrismaClient(url);
  try {
    const staff = await db.user.findUnique({ where: { email } });
    if (!staff) throw new Error(`No garage staff member with the email ${email}`);
    if (removing) await remove(db, staff.garageId);
    else await add(db, staff.garageId, staff.id);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
