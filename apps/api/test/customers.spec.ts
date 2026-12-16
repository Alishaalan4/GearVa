// Step 2.3: customers, vehicles, search and suggestions (flow.md 3, 4.3, 13).
// Tenant isolation for these endpoints lives in tenancy.spec.ts (README 5.1.6).
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { PrismaClient } from '@gearva/database';
import request from 'supertest';
import { PlatformDb } from '../src/common/db/platform-db';
import { createTestApp } from './helpers/app';

import {
  type TestStaffGarage,
  createGarageWithOwner,
  randomPhone,
  signInAsStaff,
  staffLogin,
} from './helpers/staff';

describe('Customers, vehicles, search, suggestions', () => {
  let app: INestApplication;
  let platform: PrismaClient;
  let g: TestStaffGarage;
  let owner: string;

  const http = () => request(app.getHttpServer());
  const as = (cookie: string) => ({
    get: (url: string) => http().get(url).set('Cookie', cookie),
    post: (url: string, body?: object) => http().post(url).set('Cookie', cookie).send(body),
    patch: (url: string, body: object) => http().patch(url).set('Cookie', cookie).send(body),
  });
  const newPlate = () => `T ${randomUUID().slice(0, 6).toUpperCase()}`;

  async function addCustomer(cookie = owner, phone = randomPhone()) {
    const res = await as(cookie).post('/v1/customers', { name: 'Rami Haddad', phone });
    return res.body as { id: string; phone: string };
  }

  function addCar(customerId: string, overrides: Record<string, unknown> = {}) {
    return as(owner).post(`/v1/customers/${customerId}/vehicles`, {
      plate: newPlate(),
      make: 'Toyota',
      model: 'Corolla',
      year: 2018,
      distanceUnit: 'KM',
      odometer: 85000,
      ...overrides,
    });
  }

  beforeAll(async () => {
    app = await createTestApp();
    platform = app.get(PlatformDb).client;
    g = await createGarageWithOwner(app);
    ({ cookie: owner } = await staffLogin(app, g.ownerEmail, g.password));
  });

  afterAll(async () => {
    await app?.close();
  });

  describe('customers (flow.md 3.1)', () => {
    it('adds a customer with the phone in E.164, and an audit row', async () => {
      const local = `0${randomPhone().slice(4)}`; // e.g. 070123456, typed the local way
      const res = await as(owner)
        .post('/v1/customers', { name: '  Rami Haddad ', phone: local, notes: 'VIP' })
        .expect(201);
      expect(res.body).toMatchObject({
        created: true,
        name: 'Rami Haddad',
        phone: `+961${local.slice(1)}`,
        notes: 'VIP',
        vehicles: [],
      });

      const audit = await platform.auditLog.findFirst({
        where: { action: 'customer.create', entityId: res.body.id },
      });
      expect(audit).toMatchObject({ actorType: 'STAFF', garageId: g.garageId });
    });

    it('the same phone twice returns the existing customer (flow.md 13)', async () => {
      const phone = randomPhone();
      const first = await as(owner).post('/v1/customers', { name: 'First', phone }).expect(201);
      // Typed differently, and with another name: still the same customer, unchanged.
      const spaced = `${phone.slice(0, 4)} ${phone.slice(4, 6)} ${phone.slice(6)}`;
      const again = await as(owner)
        .post('/v1/customers', { name: 'Other', phone: spaced })
        .expect(200);
      expect(again.body).toMatchObject({ id: first.body.id, created: false, name: 'First' });
      expect(await platform.owner.count({ where: { phone } })).toBe(1);
    });

    it('refuses a phone number that is not a real number', async () => {
      const res = await as(owner)
        .post('/v1/customers', { name: 'X Y', phone: '12345' })
        .expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    });

    it('viewing a customer is audit logged; editing changes only the garage data', async () => {
      const customer = await addCustomer();
      await as(owner).get(`/v1/customers/${customer.id}`).expect(200);
      expect(
        await platform.auditLog.count({
          where: { action: 'customer.view', entityId: customer.id },
        }),
      ).toBe(1);

      const edited = await as(owner)
        .patch(`/v1/customers/${customer.id}`, {
          name: 'Rami H.',
          notes: '',
          remindersOptOut: true,
        })
        .expect(200);
      expect(edited.body).toMatchObject({
        name: 'Rami H.',
        notes: null,
        remindersOptOut: true,
        phone: customer.phone,
      });
    });

    it('every role adds customers and cars (flow.md 1); an unknown id is a 404', async () => {
      const { cookie } = await signInAsStaff(app, g, 'RECEPTIONIST');
      const customer = await addCustomer(cookie);
      await as(cookie)
        .post(`/v1/customers/${customer.id}/vehicles`, {
          plate: newPlate(),
          make: 'Kia',
          model: 'Rio',
          distanceUnit: 'KM',
          odometer: 0,
        })
        .expect(201);
      await as(owner).get(`/v1/customers/${randomUUID()}`).expect(404);
    });
  });

  describe('customer list (README 5.4: paginated, no export)', () => {
    it('the most recent first, with their cars, for every role', async () => {
      const older = await addCustomer();
      const newer = await addCustomer();
      await addCar(newer.id).expect(201);
      const { cookie } = await signInAsStaff(app, g, 'MECHANIC');
      const res = await as(cookie).get('/v1/customers?pageSize=2').expect(200);
      expect(res.body.items.map((c: { id: string }) => c.id)).toEqual([newer.id, older.id]);
      expect(res.body.items[0]).toMatchObject({
        cars: [{ make: expect.any(String) }],
        phone: newer.phone,
      });
      expect(res.body.total).toBeGreaterThanOrEqual(2);
    });

    it('filters by name or phone; pages stay at most 50', async () => {
      const name = `Ziad ${randomUUID().slice(0, 6)}`;
      const phone = randomPhone();
      const customer = (await as(owner).post('/v1/customers', { name, phone }).expect(201))
        .body as { id: string };
      const byName = await as(owner)
        .get(`/v1/customers?q=${encodeURIComponent(name.toLowerCase())}`)
        .expect(200);
      expect(byName.body.items.map((c: { id: string }) => c.id)).toEqual([customer.id]);
      const local = `0${phone.slice(4)}`;
      const byPhone = await as(owner).get(`/v1/customers?q=${local}`).expect(200);
      expect(byPhone.body.items.map((c: { id: string }) => c.id)).toEqual([customer.id]);
      await as(owner).get('/v1/customers?pageSize=51').expect(400);
    });

    it('each car with its status; the searched car comes first', async () => {
      const oilId = (
        await platform.serviceType.findFirstOrThrow({
          where: { garageId: null, code: 'OIL_CHANGE' },
        })
      ).id;
      const customer = await addCustomer();
      const first = newPlate();
      const second = newPlate();
      const fine = (await addCar(customer.id, { plate: first, odometer: 50_000 }).expect(201))
        .body as { id: string };
      const late = (await addCar(customer.id, { plate: second, odometer: 50_000 }).expect(201))
        .body as { id: string };
      for (const car of [fine, late]) {
        await as(owner)
          .post('/v1/visits/quick', {
            vehicleId: car.id,
            odometer: 50_000,
            services: [{ serviceTypeId: oilId, unitPriceCents: 4000 }],
          })
          .expect(201);
      }
      await platform.reminder.updateMany({
        where: { vehicleId: fine.id, kind: 'SERVICE_DUE' },
        data: { nextDueKm: 60_000, nextDueDate: null },
      });
      await platform.reminder.updateMany({
        where: { vehicleId: late.id, kind: 'SERVICE_DUE' },
        data: { nextDueKm: 49_000, nextDueDate: null },
      });

      const res = await as(owner)
        .get(`/v1/customers?q=${encodeURIComponent(second)}`)
        .expect(200);
      expect(res.body.items).toEqual([
        expect.objectContaining({
          id: customer.id,
          cars: [
            expect.objectContaining({ plate: second, status: 'OVERDUE' }),
            expect.objectContaining({ plate: first, status: 'OK' }),
          ],
        }),
      ]);
      const noCar = await addCustomer();
      const list = await as(owner).get('/v1/customers?pageSize=1').expect(200);
      expect(list.body.items[0]).toMatchObject({ id: noCar.id, cars: [] });
    });
  });

  describe('vehicles (flow.md 3.2)', () => {
    it('stores the odometer in km for a car on miles, and estimates today', async () => {
      const customer = await addCustomer();
      const res = await addCar(customer.id, { distanceUnit: 'MI', odometer: 100 }).expect(201);
      expect(res.body).toMatchObject({
        distanceUnit: 'MI',
        currentKm: 161,
        estimatedKm: 161,
        avgDailyKm: null,
        customer: { id: customer.id, phone: customer.phone },
      });
      await as(owner).get(`/v1/vehicles/${res.body.id}`).expect(200);
      expect(
        await platform.auditLog.count({ where: { action: 'vehicle.view', entityId: res.body.id } }),
      ).toBe(1);
    });

    it('an existing plate answers with that car instead of failing silently', async () => {
      const first = await addCustomer();
      const car = (await addCar(first.id, { plate: 'z 123-987' }).expect(201)).body;
      const second = await addCustomer();
      // Same plate typed another way, for another customer.
      const res = await addCar(second.id, { plate: 'Z123987' }).expect(409);
      expect(res.body).toMatchObject({
        code: 'VEHICLE_PLATE_EXISTS',
        details: { vehicle: { id: car.id, plate: 'z 123-987' }, customer: { id: first.id } },
      });

      const other = (await addCar(second.id).expect(201)).body;
      const rename = await as(owner)
        .patch(`/v1/vehicles/${other.id}`, { plate: 'Z-123-987' })
        .expect(409);
      expect(rename.body.code).toBe('VEHICLE_PLATE_EXISTS');
    });

    it('a customer can have any number of cars (flow.md 3.2.1)', async () => {
      const customer = await addCustomer();
      await addCar(customer.id).expect(201);
      await addCar(customer.id).expect(201);
      const detail = await as(owner).get(`/v1/customers/${customer.id}`).expect(200);
      expect(detail.body.vehicles).toHaveLength(2);
    });

    it('editing a car never changes its odometer', async () => {
      const customer = await addCustomer();
      const car = (await addCar(customer.id).expect(201)).body;
      const res = await as(owner)
        .patch(`/v1/vehicles/${car.id}`, { make: 'Lexus', odometer: 1 })
        .expect(200);
      expect(res.body).toMatchObject({ make: 'Lexus', currentKm: 85000 });
    });
  });

  describe('the search box (flow.md 3.3, step 7.30)', () => {
    const find = async (q: string): Promise<string[]> => {
      const res = await as(owner)
        .get(`/v1/customers?pageSize=50&q=${encodeURIComponent(q)}`)
        .expect(200);
      expect(res.body.total).toBe(res.body.items.length);
      return res.body.items.map((c: { id: string }) => c.id);
    };

    it('finds a customer by any part of the name, phone, email, plate or car', async () => {
      const tag = randomUUID().slice(0, 8);
      const phone = randomPhone();
      const email = `zeina.${tag}@example.com`;
      const { id } = (
        await as(owner)
          .post('/v1/customers', { name: `Zeina ${tag}n`, phone, email })
          .expect(201)
      ).body as { id: string };
      const plate = `Q ${tag}`;
      await addCar(id, { plate, make: `Make${tag}`, model: 'Corolla', year: 2018 }).expect(201);
      for (const q of [
        `ina ${tag}N`, // the name, any case
        `0${phone.slice(4)}`, // the phone as people write it
        phone.slice(4, -1), // as they type it
        email.slice(3).toUpperCase(),
        `q${tag.slice(0, 5)}`, // the plate without its space
        tag.slice(1), // the plate without its letter
        `make${tag} corolla 2018`,
      ]) {
        expect(await find(q)).toEqual([id]);
      }
      // "%" and "_" are letters like any other, not wildcards
      expect(await find(`${tag.slice(0, 3)}%${tag.slice(5)}`)).toEqual([]);
      expect(await find('zz-no-such')).toEqual([]);
    });

    it('an exact plate comes before plates that contain it', async () => {
      const digits = String(Math.floor(Math.random() * 9e6) + 1e6);
      const exact = await addCustomer();
      await addCar(exact.id, { plate: digits }).expect(201);
      const other = await addCustomer();
      await addCar(other.id, { plate: `B ${digits}` }).expect(201);
      expect((await find(digits)).slice(0, 2)).toEqual([exact.id, other.id]);
    });

    it('three digits are not a phone, and the text has a limit', async () => {
      const customer = await addCustomer();
      expect(await find(customer.phone.slice(-3))).not.toContain(customer.id);
      await as(owner)
        .get(`/v1/customers?q=${'x'.repeat(61)}`)
        .expect(400);
    });

    it('pages do not repeat or miss anyone', async () => {
      const all = await as(owner).get('/v1/customers?pageSize=10').expect(200);
      const seen = new Set<string>();
      for (let page = 1; (page - 1) * 10 < all.body.total; page++) {
        const res = await as(owner).get(`/v1/customers?pageSize=10&page=${page}`).expect(200);
        for (const c of res.body.items) seen.add(c.id);
      }
      expect(seen.size).toBe(all.body.total);
    });

    it('a car that is due shows Overdue, Due soon or OK', async () => {
      const oilId = (
        await platform.serviceType.findFirstOrThrow({
          where: { garageId: null, code: 'OIL_CHANGE' },
        })
      ).id;
      const customer = await addCustomer();
      const plate = newPlate();
      const car = (await addCar(customer.id, { plate, odometer: 50_000 }).expect(201)).body as {
        id: string;
      };
      await as(owner)
        .post('/v1/visits/quick', {
          vehicleId: car.id,
          odometer: 50_000,
          services: [{ serviceTypeId: oilId, unitPriceCents: 4000 }],
        })
        .expect(201);
      const statusAt = async (nextDueKm: number) => {
        await platform.reminder.updateMany({
          where: { vehicleId: car.id, kind: 'SERVICE_DUE' },
          data: { nextDueKm, nextDueDate: null },
        });
        const res = await as(owner)
          .get(`/v1/customers?q=${encodeURIComponent(plate)}`)
          .expect(200);
        return res.body.items[0].cars[0].status as string;
      };
      // The car was read today at 50,000 km; the lead is 500 km.
      expect(await statusAt(49_990)).toBe('OVERDUE');
      expect(await statusAt(50_300)).toBe('SOON');
      expect(await statusAt(60_000)).toBe('OK');
    });
  });

  describe('suggestions (flow.md 4.3)', () => {
    it('one entry per value whatever the case, most used first, first spelling kept', async () => {
      const make = `Brand${randomUUID().slice(0, 5)}`;
      const customer = await addCustomer();
      await addCar(customer.id, { make }).expect(201);
      await addCar(customer.id, { make: ` ${make.toUpperCase()} ` }).expect(201);
      await addCar(customer.id, { make: `${make}x` }).expect(201);

      const res = await as(owner)
        .get(`/v1/suggestions?field=VEHICLE_MAKE&q=${make.slice(0, 7).toLowerCase()}`)
        .expect(200);
      expect(res.body.items).toEqual([
        { value: make, useCount: 2 },
        { value: `${make}x`, useCount: 1 },
      ]);
    });

    it('needs a known field', async () => {
      await as(owner).get('/v1/suggestions?field=NOPE').expect(400);
    });
  });
});
