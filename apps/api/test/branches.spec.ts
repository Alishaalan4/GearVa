// Step 7.17 (flow.md 1.1): staff of one branch see only that branch's customers, cars,
// visits, reminders and messages. One garage, two branches: Main (BR1) and Second (BR2).
// `mainOnly` is a customer of BR1, `secondOnly` of BR2, and `shared` visited both.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { PrismaClient } from '@gearva/database';
import request from 'supertest';
import { PasswordService } from '../src/auth/password.service';
import { PlatformDb } from '../src/common/db/platform-db';
import { createTestApp } from './helpers/app';
import {
  type TestStaffGarage,
  addBranch,
  createGarageWithOwner,
  randomPhone,
  signInAsStaff,
  staffLogin,
} from './helpers/staff';

interface Person {
  customerId: string;
  name: string;
  phone: string;
  carId: string;
  plate: string;
}

describe('Branches: each branch sees its own customers (flow.md 1.1)', () => {
  let app: INestApplication;
  let platform: PrismaClient;
  let g: TestStaffGarage;
  let secondId: string;
  let owner: string;
  let allManager: string;
  let mainReception: string;
  let secondManager: string;
  let secondMechanic: string;
  let oilId: string;
  let mainOnly: Person;
  let secondOnly: Person;
  let shared: Person;
  let mainVisitId: string;
  let secondVisitId: string;

  const as = (cookie: string) => ({
    get: (url: string) => request(app.getHttpServer()).get(url).set('Cookie', cookie),
    post: (url: string, body?: object) =>
      request(app.getHttpServer()).post(url).set('Cookie', cookie).send(body),
    patch: (url: string, body: object) =>
      request(app.getHttpServer()).patch(url).set('Cookie', cookie).send(body),
  });

  async function signInAt(role: 'MANAGER' | 'MECHANIC' | 'RECEPTIONIST', branchId: string) {
    const email = `${role.toLowerCase()}-${randomUUID().slice(0, 8)}@test.local`;
    const password = 'staff password 123';
    await platform.user.create({
      data: {
        garageId: g.garageId,
        branchId,
        email,
        name: `Branch ${role}`,
        role,
        locale: 'en',
        passwordHash: await app.get(PasswordService).hash(password),
      },
    });
    return (await staffLogin(app, email, password)).cookie;
  }

  async function person(cookie: string, name: string, extra: object = {}): Promise<Person> {
    const phone = randomPhone();
    const plate = `B ${randomUUID().slice(0, 6).toUpperCase()}`;
    const customer = (
      await as(cookie)
        .post('/v1/customers', { name, phone, ...extra })
        .expect(201)
    ).body;
    const car = (
      await as(cookie)
        .post(`/v1/customers/${customer.id}/vehicles`, {
          plate,
          make: 'Kia',
          model: 'Rio',
          distanceUnit: 'KM',
          odometer: 50_000,
        })
        .expect(201)
    ).body;
    return { customerId: customer.id, name, phone, carId: car.id, plate };
  }

  /** A finished, unpaid oil change, already overdue so it shows in the reminders. */
  async function overdueVisit(cookie: string, p: Person, cents: number, branchId?: string) {
    const visit = (
      await as(cookie)
        .post('/v1/visits/quick', {
          vehicleId: p.carId,
          odometer: 50_100,
          ...(branchId ? { branchId } : {}),
          services: [{ serviceTypeId: oilId, unitPriceCents: cents }],
        })
        .expect(201)
    ).body;
    await platform.reminder.updateMany({
      where: { vehicleId: p.carId, kind: 'SERVICE_DUE', sourceRecord: { visitId: visit.id } },
      data: { nextDueKm: 50_000, nextDueDate: null },
    });
    return visit;
  }

  const names = (body: { items: { customer?: { name: string }; name?: string }[] }) =>
    [...new Set(body.items.map((i) => i.customer?.name ?? i.name))].sort();

  beforeAll(async () => {
    app = await createTestApp();
    platform = app.get(PlatformDb).client;
    g = await createGarageWithOwner(app);
    secondId = (await addBranch(app, g.garageId, 'Second')).id;
    owner = (await staffLogin(app, g.ownerEmail, g.password)).cookie;
    allManager = (await signInAsStaff(app, g, 'MANAGER')).cookie;
    mainReception = (await signInAsStaff(app, g, 'RECEPTIONIST')).cookie;
    secondManager = await signInAt('MANAGER', secondId);
    secondMechanic = await signInAt('MECHANIC', secondId);
    oilId = (
      await platform.serviceType.findFirstOrThrow({ where: { garageId: null, code: 'OIL_CHANGE' } })
    ).id;

    mainOnly = await person(owner, 'Main Only');
    await overdueVisit(owner, mainOnly, 1000);
    secondOnly = await person(secondManager, 'Second Only');
    await overdueVisit(secondManager, secondOnly, 2000);
    shared = await person(owner, 'Shared');
    mainVisitId = (await overdueVisit(owner, shared, 3000)).id;
    secondVisitId = (await overdueVisit(owner, shared, 4000, secondId)).id;
  });

  afterAll(() => app.close());

  it('the customers list: own branch only; the owner and all-branch managers see everyone', async () => {
    const list = async (cookie: string) =>
      names((await as(cookie).get('/v1/customers').expect(200)).body);
    expect(await list(secondManager)).toEqual(['Second Only', 'Shared']);
    expect(await list(secondMechanic)).toEqual(['Second Only', 'Shared']);
    expect(await list(mainReception)).toEqual(['Main Only', 'Shared']);
    expect(await list(owner)).toEqual(['Main Only', 'Second Only', 'Shared']);
    expect(await list(allManager)).toEqual(['Main Only', 'Second Only', 'Shared']);
  });

  it('the owner sees each customer’s branches; branch staff see none (step 7.19)', async () => {
    const of = async (cookie: string, p: Person) => {
      const item = (await as(cookie).get(`/v1/customers?q=${p.phone}`).expect(200)).body.items[0];
      const page = (await as(cookie).get(`/v1/customers/${p.customerId}`).expect(200)).body;
      expect(page.branches).toEqual(item.branches);
      return item.branches.map((b: { code: string }) => b.code);
    };
    expect(await of(owner, shared)).toEqual(['BR1', 'BR2']);
    expect(await of(allManager, secondOnly)).toEqual(['BR2']);
    expect(await of(secondManager, shared)).toEqual([]);
    expect(await of(mainReception, shared)).toEqual([]);
    const single = await createGarageWithOwner(app);
    const cookie = (await staffLogin(app, single.ownerEmail, single.password)).cookie;
    const c = await as(cookie)
      .post('/v1/customers', { name: 'One Branch', phone: randomPhone() })
      .expect(201);
    expect(c.body.branches).toEqual([]);
  });

  it('the branch filter: for people of all branches only (step 7.19)', async () => {
    const list = async (cookie: string, branchId: string, q = '') =>
      (await as(cookie).get(`/v1/customers?branchId=${branchId}${q}`).expect(200)).body;
    const second = await list(owner, secondId);
    expect(names(second)).toEqual(['Second Only', 'Shared']);
    expect(second.total).toBe(2);
    expect(names(await list(owner, g.branchId))).toEqual(['Main Only', 'Shared']);
    expect(names(await list(owner, secondId, `&q=${mainOnly.phone}`))).toEqual([]);
    // Branch staff keep their own branch, whatever they ask for.
    expect(names(await list(secondManager, g.branchId))).toEqual(['Second Only', 'Shared']);
    const other = await createGarageWithOwner(app);
    expect(names(await list(owner, other.branchId))).toEqual([]);
    await as(owner).get('/v1/customers?branchId=nope').expect(400);
  });

  it('the list total counts only the branch too', async () => {
    const res = await as(secondManager).get('/v1/customers').expect(200);
    expect(res.body.total).toBe(2);
  });

  it('search finds nothing of another branch: empty box, name, phone or plate', async () => {
    const find = async (cookie: string, q: string) =>
      names(
        (
          await as(cookie)
            .get(`/v1/search?q=${encodeURIComponent(q)}`)
            .expect(200)
        ).body,
      );
    expect(await find(secondManager, '')).toEqual(['Second Only', 'Shared']);
    for (const q of ['Main Only', mainOnly.phone, mainOnly.plate]) {
      expect(await find(secondManager, q)).toEqual([]);
      expect(await find(owner, q)).toEqual(['Main Only']);
    }
    expect(await find(secondManager, secondOnly.plate)).toEqual(['Second Only']);
  });

  it('another branch’s customer and car cannot be opened, changed or served by id', async () => {
    const m = as(secondManager);
    await m.get(`/v1/customers/${mainOnly.customerId}`).expect(404);
    await m.patch(`/v1/customers/${mainOnly.customerId}`, { name: 'Taken' }).expect(404);
    await m.post(`/v1/customers/${mainOnly.customerId}/app-password-reset`).expect(404);
    await m.get(`/v1/customers/${mainOnly.customerId}/whatsapp`).expect(404);
    await m
      .post(`/v1/customers/${mainOnly.customerId}/whatsapp-sent`, { template: 'FREE' })
      .expect(404);
    await m
      .post(`/v1/customers/${mainOnly.customerId}/vehicles`, {
        plate: 'X 1',
        make: 'Kia',
        model: 'Rio',
        distanceUnit: 'KM',
        odometer: 1,
      })
      .expect(404);
    await m.get(`/v1/vehicles/${mainOnly.carId}`).expect(404);
    await m.patch(`/v1/vehicles/${mainOnly.carId}`, { make: 'Taken' }).expect(404);
    await m.get(`/v1/vehicles/${mainOnly.carId}/history`).expect(404);
    await m.get(`/v1/vehicles/${mainOnly.carId}/prefill?serviceTypeId=${oilId}`).expect(404);
    await m.post('/v1/visits', { vehicleId: mainOnly.carId, odometer: 50_200 }).expect(404);
    await m
      .post('/v1/visits/quick', {
        vehicleId: mainOnly.carId,
        odometer: 50_200,
        services: [{ serviceTypeId: oilId, unitPriceCents: 1 }],
      })
      .expect(404);
    const kept = await platform.garageCustomer.findUniqueOrThrow({
      where: { id: mainOnly.customerId },
      include: { branches: true },
    });
    expect(kept.name).toBe('Main Only');
    expect(kept.branches.map((b) => b.branchId)).toEqual([g.branchId]);
  });

  it('a car that visited both: each branch sees only its own visits, prices and debt', async () => {
    const history = async (cookie: string) =>
      (
        (await as(cookie).get(`/v1/vehicles/${shared.carId}/history`).expect(200)).body.items as {
          visit: { id: string };
        }[]
      ).map((r) => r.visit.id);
    expect(await history(secondManager)).toEqual([secondVisitId]);
    expect(await history(mainReception)).toEqual([mainVisitId]);
    expect((await history(owner)).sort()).toEqual([mainVisitId, secondVisitId].sort());

    await as(secondManager).get(`/v1/visits/${mainVisitId}`).expect(404);
    await as(secondManager)
      .get(`/v1/customers/${shared.customerId}/whatsapp?visitId=${mainVisitId}`)
      .expect(404);

    const prefill = (cookie: string) =>
      as(cookie).get(`/v1/vehicles/${shared.carId}/prefill?serviceTypeId=${oilId}`).expect(200);
    expect((await prefill(secondManager)).body.last.unitPriceCents).toBe(4000);
    expect((await prefill(mainReception)).body.last.unitPriceCents).toBe(3000);

    const debts = async (cookie: string) =>
      JSON.stringify((await as(cookie).get('/v1/debts').expect(200)).body);
    expect(await debts(secondManager)).not.toContain('Main Only');
    expect(await debts(secondManager)).toContain('Second Only');
  });

  it('reminders: only for services done at the branch', async () => {
    const attention = async (cookie: string) =>
      names((await as(cookie).get('/v1/reminders/attention').expect(200)).body);
    // The second visit completed Shared's reminder from the main branch.
    expect(await attention(secondManager)).toEqual(['Second Only', 'Shared']);
    expect(await attention(mainReception)).toEqual(['Main Only']);
    expect(await attention(owner)).toEqual(['Main Only', 'Second Only', 'Shared']);
    const due = await as(secondManager).get('/v1/reminders/due').expect(200);
    expect(names(due.body)).not.toContain('Main Only');

    const theirs = await platform.reminder.findFirstOrThrow({
      where: { vehicleId: mainOnly.carId, kind: 'SERVICE_DUE' },
    });
    await as(secondManager)
      .post(`/v1/reminders/${theirs.id}/whatsapp-sent`, { round: 1 })
      .expect(404);
  });

  it('the car status on the lists comes from the branch’s own services', async () => {
    const status = async (cookie: string) =>
      (await as(cookie).get(`/v1/customers?q=${shared.phone}`).expect(200)).body.items[0].status;
    expect(await status(secondManager)).toBe('OVERDUE');
    expect(await status(mainReception)).toBe('NONE');
    expect(await status(owner)).toBe('OVERDUE');
  });

  it('the message log of a branch manager holds only the branch’s messages', async () => {
    await as(owner)
      .post(`/v1/customers/${shared.customerId}/whatsapp-sent`, {
        template: 'CAR_READY',
        visitId: mainVisitId,
      })
      .expect(200);
    await as(secondManager)
      .post(`/v1/customers/${secondOnly.customerId}/whatsapp-sent`, { template: 'FREE' })
      .expect(200);
    const mine = await as(secondManager).get('/v1/notifications?pageSize=50').expect(200);
    const all = await as(owner).get('/v1/notifications?pageSize=50').expect(200);
    const who = (body: { items: { to: { name: string } | null }[] }) => [
      ...new Set(body.items.map((i) => i.to?.name)),
    ];
    expect(who(mine.body)).toContain('Second Only');
    expect(who(mine.body)).not.toContain('Main Only');
    expect(who(all.body)).toContain('Main Only');
    const rows = await platform.notification.findMany({
      where: { id: { in: (mine.body.items as { id: string }[]).map((i) => i.id) } },
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.branchId === secondId)).toBe(true);
  });

  describe('a phone another branch already has (step 7.18)', () => {
    let p: Person;

    beforeAll(async () => {
      p = await person(owner, 'Main Name', { email: 'main@test.local', notes: 'main secret' });
      await as(owner).patch(`/v1/vehicles/${p.carId}`, { notes: 'main car secret' }).expect(200);
    });

    it('gives the branch its own clean file and tells it nothing about the other one', async () => {
      await as(secondManager).get(`/v1/customers/${p.customerId}`).expect(404);
      const added = await as(secondManager)
        .post('/v1/customers', { name: 'Second Name', phone: p.phone, notes: 'second note' })
        .expect(201);
      expect(added.body).toMatchObject({
        id: p.customerId,
        created: true,
        name: 'Second Name',
        email: null,
        notes: 'second note',
        vehicles: [],
      });
      const seen = [
        await as(secondManager).get(`/v1/customers/${p.customerId}`).expect(200),
        await as(secondManager).get('/v1/customers?pageSize=50').expect(200),
        await as(secondManager)
          .get(`/v1/search?q=${encodeURIComponent(p.phone)}`)
          .expect(200),
        await as(secondManager).get(`/v1/customers/${p.customerId}/whatsapp`).expect(200),
        await as(secondManager).get('/v1/notifications?pageSize=50').expect(200),
      ];
      for (const res of seen) {
        const text = JSON.stringify(res.body);
        for (const secret of ['Main Name', 'main@test.local', 'main secret', p.plate]) {
          expect(text).not.toContain(secret);
        }
      }
      // Still one person in the garage, so one app account.
      expect(
        await platform.garageCustomer.count({
          where: { garageId: g.garageId, owner: { phone: p.phone } },
        }),
      ).toBe(1);
    });

    it('adding them again opens the branch’s own file', async () => {
      const again = await as(secondManager)
        .post('/v1/customers', { name: 'Third Name', phone: p.phone })
        .expect(200);
      expect(again.body).toMatchObject({ created: false, name: 'Second Name' });
    });

    it('finds them by its own name or phone, never by the other branch’s name or plate', async () => {
      const list = async (cookie: string, q: string) =>
        names(
          (
            await as(cookie)
              .get(`/v1/customers?q=${encodeURIComponent(q)}`)
              .expect(200)
          ).body,
        );
      const search = async (cookie: string, q: string) =>
        names(
          (
            await as(cookie)
              .get(`/v1/search?q=${encodeURIComponent(q)}`)
              .expect(200)
          ).body,
        );
      for (const find of [list, search]) {
        expect(await find(secondManager, 'Second Name')).toEqual(['Second Name']);
        expect(await find(secondManager, p.phone)).toEqual(['Second Name']);
        expect(await find(secondManager, 'Main Name')).toEqual([]);
        expect(await find(secondManager, p.plate)).toEqual([]);
        expect(await find(mainReception, 'Second Name')).toEqual([]);
        expect(await find(mainReception, 'Main Name')).toEqual(['Main Name']);
        expect(await find(owner, 'Main Name')).toEqual(['Main Name']);
      }
    });

    it('a change in one branch never reaches the other', async () => {
      await as(secondManager)
        .patch(`/v1/customers/${p.customerId}`, {
          name: 'Second Edited',
          email: 'second@test.local',
          notes: null,
        })
        .expect(200);
      const main = await as(mainReception).get(`/v1/customers/${p.customerId}`).expect(200);
      expect(main.body).toMatchObject({
        name: 'Main Name',
        email: 'main@test.local',
        notes: 'main secret',
      });
      await as(mainReception)
        .patch(`/v1/customers/${p.customerId}`, { notes: 'main edited' })
        .expect(200);
      const second = await as(secondManager).get(`/v1/customers/${p.customerId}`).expect(200);
      expect(second.body).toMatchObject({
        name: 'Second Edited',
        email: 'second@test.local',
        notes: null,
      });
    });

    it('the car stays hidden until the branch adds its plate; then it is the same car', async () => {
      await as(secondManager).get(`/v1/vehicles/${p.carId}`).expect(404);
      await as(secondManager)
        .post('/v1/visits', { vehicleId: p.carId, odometer: 50_400 })
        .expect(404);
      const car = await as(secondManager)
        .post(`/v1/customers/${p.customerId}/vehicles`, {
          plate: p.plate,
          make: 'Kia',
          model: 'Rio',
          distanceUnit: 'KM',
          odometer: 50_000,
          notes: 'second car note',
        })
        .expect(201);
      expect(car.body).toMatchObject({
        id: p.carId,
        notes: 'second car note',
        customer: { name: 'Second Edited' },
      });
      await as(secondManager)
        .patch(`/v1/vehicles/${p.carId}`, { notes: 'second car edited' })
        .expect(200);
      const main = await as(mainReception).get(`/v1/vehicles/${p.carId}`).expect(200);
      expect(main.body).toMatchObject({
        notes: 'main car secret',
        customer: { name: 'Main Name' },
      });
      expect(await platform.vehicle.count({ where: { garageCustomerId: p.customerId } })).toBe(1);
    });

    it('its visits, invoices, debts and reminders carry the branch’s own name and email', async () => {
      const visit = await overdueVisit(secondManager, p, 7000);
      expect(visit.customer.name).toBe('Second Edited');
      const invoice = await platform.invoice.findUniqueOrThrow({ where: { id: visit.invoice.id } });
      expect(invoice.customerSnapshot).toMatchObject({ name: 'Second Edited' });
      for (const url of [
        '/v1/invoices',
        '/v1/debts',
        '/v1/reminders/attention',
        '/v1/revenue?period=DAY',
      ]) {
        const text = JSON.stringify((await as(secondManager).get(url).expect(200)).body);
        expect(text).toContain('Second Edited');
        expect(text).not.toContain('Main Name');
      }
      const ready = await platform.notification.findFirstOrThrow({
        where: { refId: visit.id, type: 'CAR_READY' },
      });
      expect(ready.payload).toMatchObject({ name: 'Second Edited' });
      // Main did nothing for this car, so nothing shows there.
      const history = await as(mainReception).get(`/v1/vehicles/${p.carId}/history`).expect(200);
      expect(history.body.total).toBe(0);
    });

    it('the owner sees one customer, with the car and every branch’s visits', async () => {
      const res = await as(owner).get(`/v1/customers/${p.customerId}`).expect(200);
      expect(res.body).toMatchObject({ name: 'Main Name', email: 'main@test.local' });
      expect(res.body.vehicles).toHaveLength(1);
      const history = await as(owner).get(`/v1/vehicles/${p.carId}/history`).expect(200);
      expect(history.body.total).toBe(1);
    });

    it('"no reminders" is the person’s wish: it holds for every branch', async () => {
      await as(secondManager)
        .patch(`/v1/customers/${p.customerId}`, { remindersOptOut: true })
        .expect(200);
      const main = await as(mainReception).get(`/v1/customers/${p.customerId}`).expect(200);
      expect(main.body.remindersOptOut).toBe(true);
    });
  });

  it('a new car of a shared customer shows only at the branch that added it', async () => {
    const car = await as(secondManager)
      .post(`/v1/customers/${shared.customerId}/vehicles`, {
        plate: `N ${randomUUID().slice(0, 6)}`,
        make: 'Kia',
        model: 'Ceed',
        distanceUnit: 'KM',
        odometer: 10,
      })
      .expect(201);
    await as(mainReception).get(`/v1/vehicles/${car.body.id}`).expect(404);
    const file = await as(mainReception).get(`/v1/customers/${shared.customerId}`).expect(200);
    expect(file.body.vehicles.map((v: { id: string }) => v.id)).toEqual([shared.carId]);
    await as(owner).get(`/v1/vehicles/${car.body.id}`).expect(200);
  });

  it('a plate of another branch is refused without saying whose it is', async () => {
    const mine = await person(secondManager, 'Plate Tester');
    const res = await as(secondManager)
      .post(`/v1/customers/${mine.customerId}/vehicles`, {
        plate: mainOnly.plate,
        make: 'Kia',
        model: 'Rio',
        distanceUnit: 'KM',
        odometer: 1,
      })
      .expect(409);
    expect(res.body.code).toBe('VEHICLE_PLATE_OTHER_BRANCH');
    expect(JSON.stringify(res.body)).not.toContain('Main Only');
    expect(JSON.stringify(res.body)).not.toContain(mainOnly.phone);
    const rename = await as(secondManager)
      .patch(`/v1/vehicles/${mine.carId}`, { plate: mainOnly.plate })
      .expect(409);
    expect(rename.body.code).toBe('VEHICLE_PLATE_OTHER_BRANCH');
  });

  it('adding a customer: the owner may choose the branch, branch staff only their own', async () => {
    const p = await person(owner, 'Chosen Branch', { branchId: secondId });
    await as(secondManager).get(`/v1/customers/${p.customerId}`).expect(200);
    await as(mainReception).get(`/v1/customers/${p.customerId}`).expect(404);

    await as(secondManager)
      .post('/v1/customers', { name: 'Nope', phone: randomPhone(), branchId: g.branchId })
      .expect(403);
    const other = await createGarageWithOwner(app);
    await as(owner)
      .post('/v1/customers', { name: 'Nope', phone: randomPhone(), branchId: other.branchId })
      .expect(404);
  });

  it('a visit recorded for a branch makes the customer visible there', async () => {
    const p = await person(owner, 'Visits Second');
    await as(secondMechanic).get(`/v1/customers/${p.customerId}`).expect(404);
    await as(owner)
      .post('/v1/visits', { vehicleId: p.carId, odometer: 50_300, branchId: secondId })
      .expect(201);
    await as(secondMechanic).get(`/v1/customers/${p.customerId}`).expect(200);
  });

  it('a visit by the owner goes to the customer’s only branch unless another is chosen', async () => {
    const p = await person(owner, 'Stays Second', { branchId: secondId });
    const visit = await as(owner)
      .post('/v1/visits', { vehicleId: p.carId, odometer: 50_300 })
      .expect(201);
    expect(visit.body.branch.id).toBe(secondId);
    await as(mainReception).get(`/v1/customers/${p.customerId}`).expect(404);
    const both = await as(owner)
      .post('/v1/visits', { vehicleId: shared.carId, odometer: 50_300 })
      .expect(201);
    expect(both.body.branch.id).toBe(g.branchId);
  });

  it('a manager moved to another branch sees the new branch at once', async () => {
    const email = `moved-${randomUUID().slice(0, 8)}@test.local`;
    const password = 'staff password 123';
    const user = await platform.user.create({
      data: {
        garageId: g.garageId,
        branchId: secondId,
        email,
        name: 'Moved',
        role: 'MANAGER',
        locale: 'en',
        passwordHash: await app.get(PasswordService).hash(password),
      },
    });
    const { cookie } = await staffLogin(app, email, password);
    await as(cookie).get(`/v1/customers/${mainOnly.customerId}`).expect(404);
    await as(owner).patch(`/v1/users/${user.id}`, { branchId: g.branchId }).expect(200);
    const after = (await staffLogin(app, email, password)).cookie;
    await as(after).get(`/v1/customers/${mainOnly.customerId}`).expect(200);
    await as(after).get(`/v1/customers/${secondOnly.customerId}`).expect(404);
  });
});
