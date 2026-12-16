// Step 7.23 (flow.md 2.4, mobile-api.md 2): customers with a phone, an email or both; the
// first sign-in creates the password; a garage resets it; what one garage (or branch) may
// learn about a person another one knows.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { PrismaClient } from '@gearva/database';
import request from 'supertest';
import { LoginAttemptsService } from '../src/auth/login-attempts.service';
import { PasswordService } from '../src/auth/password.service';
import { PlatformDb } from '../src/common/db/platform-db';
import { createTestApp } from './helpers/app';
import { latestOwnerLinkToken } from './helpers/owners';
import {
  type TestStaffGarage,
  addBranch,
  createGarageWithOwner,
  randomPhone,
  signInAsStaff,
  staffLogin,
} from './helpers/staff';

const PASSWORD = 'my red kia 7';

describe('Customer sign-in by phone or email (step 7.23)', () => {
  let app: INestApplication;
  let platform: PrismaClient;
  let g: TestStaffGarage;
  let other: TestStaffGarage;
  let owner: string;
  let otherOwner: string;
  let manager: string;
  let receptionist: string;

  const http = () => request(app.getHttpServer());
  const as = (cookie: string) => ({
    get: (url: string) => http().get(url).set('Cookie', cookie),
    post: (url: string, body?: object) => http().post(url).set('Cookie', cookie).send(body),
    patch: (url: string, body: object) => http().patch(url).set('Cookie', cookie).send(body),
  });
  const mobile = (path: string, body: object) => http().post(`/mobile/v1/auth/${path}`).send(body);
  const me = (token: string) => http().get('/mobile/v1/me').set('Authorization', `Bearer ${token}`);
  const uniqueEmail = () => `sara-${randomUUID().slice(0, 8)}@test.local`;
  const add = async (cookie: string, body: object) =>
    (await as(cookie).post('/v1/customers', { name: 'Sara Haddad', ...body })).body;

  beforeAll(async () => {
    app = await createTestApp();
    platform = app.get(PlatformDb).client;
    g = await createGarageWithOwner(app);
    other = await createGarageWithOwner(app);
    owner = (await staffLogin(app, g.ownerEmail, g.password)).cookie;
    otherOwner = (await staffLogin(app, other.ownerEmail, other.password)).cookie;
    manager = (await signInAsStaff(app, g, 'MANAGER')).cookie;
    receptionist = (await signInAsStaff(app, g, 'RECEPTIONIST')).cookie;
  });

  afterAll(() => app.close());

  describe('adding a customer', () => {
    it('needs a phone or an email', async () => {
      for (const body of [{}, { phone: '' }, { email: '' }, { phone: '', email: '' }]) {
        const res = await as(owner)
          .post('/v1/customers', { name: 'Nobody', ...body })
          .expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
    });

    it('with only an email: no phone anywhere, and the same email finds them again', async () => {
      const email = uniqueEmail();
      const first = await as(owner)
        .post('/v1/customers', { name: 'Email Only', email: email.toUpperCase() })
        .expect(201);
      expect(first.body).toMatchObject({ phone: null, email, appStatus: 'NONE', appSince: null });
      const again = await as(owner).post('/v1/customers', { name: 'Someone', email }).expect(200);
      expect(again.body).toMatchObject({ id: first.body.id, created: false, name: 'Email Only' });

      const bySearch = await as(owner)
        .get(`/v1/search?q=${encodeURIComponent(email)}`)
        .expect(200);
      expect(bySearch.body.items[0].customer).toEqual({
        id: first.body.id,
        name: 'Email Only',
        phone: null,
        email,
      });
      const byList = await as(owner)
        .get(`/v1/customers?q=${encodeURIComponent(email)}`)
        .expect(200);
      expect(byList.body.total).toBe(1);
      const options = await as(owner).get(`/v1/customers/${first.body.id}/messages`).expect(200);
      expect(options.body.to).toEqual({ phone: null, app: false, email });
      const whatsapp = await as(owner)
        .post(`/v1/customers/${first.body.id}/whatsapp-sent`, { template: 'FREE' })
        .expect(409);
      expect(whatsapp.body.code).toBe('CUSTOMER_PHONE_REQUIRED');
    });

    it('a visit, an invoice and a reminder work without a phone', async () => {
      const c = await add(owner, { email: uniqueEmail() });
      const car = (
        await as(owner)
          .post(`/v1/customers/${c.id}/vehicles`, {
            plate: `E ${randomUUID().slice(0, 6)}`,
            make: 'Kia',
            model: 'Rio',
            distanceUnit: 'KM',
            odometer: 50_000,
          })
          .expect(201)
      ).body;
      const oil = await platform.serviceType.findFirstOrThrow({
        where: { garageId: null, code: 'OIL_CHANGE' },
      });
      const visit = await as(owner)
        .post('/v1/visits/quick', {
          vehicleId: car.id,
          odometer: 50_100,
          services: [{ serviceTypeId: oil.id, unitPriceCents: 4000, nextDueOdometer: 50_200 }],
        })
        .expect(201);
      const invoice = await as(owner).get(`/v1/invoices/${visit.body.invoice.id}`).expect(200);
      expect(invoice.body.customer.phone).toBeNull();
      const list = await as(owner).get('/v1/reminders/attention?pageSize=50').expect(200);
      const item = list.body.items.find(
        (i: { customer: { id: string } }) => i.customer.id === c.id,
      );
      expect(item).toMatchObject({ message: { to: { phone: null } }, customer: { phone: null } });
      await as(owner).get('/v1/debts').expect(200);
      await as(owner).get('/v1/revenue?period=DAY').expect(200);
    });

    it('a phone added later reaches the person, once and for free numbers only', async () => {
      const taken = await add(owner, { phone: randomPhone() });
      const c = await add(owner, { email: uniqueEmail() });
      const used = await as(owner)
        .patch(`/v1/customers/${c.id}`, { phone: taken.phone })
        .expect(409);
      expect(used.body.code).toBe('PHONE_NOT_AVAILABLE');
      const phone = randomPhone();
      const ok = await as(owner).patch(`/v1/customers/${c.id}`, { phone }).expect(200);
      expect(ok.body.phone).toBe(phone);
      // Their identity now: it does not change here any more.
      await as(owner).patch(`/v1/customers/${c.id}`, { phone: randomPhone() }).expect(409);
      expect((await mobile('start', { identifier: phone }).expect(200)).body.next).toBe(
        'CREATE_PASSWORD',
      );
    });

    it('the last way to reach someone cannot be removed', async () => {
      const c = await add(owner, { email: uniqueEmail() });
      const res = await as(owner).patch(`/v1/customers/${c.id}`, { email: '' }).expect(400);
      expect(res.body.code).toBe('CUSTOMER_CONTACT_REQUIRED');
      const both = await add(owner, { email: uniqueEmail(), phone: randomPhone() });
      await as(owner).patch(`/v1/customers/${both.id}`, { email: '' }).expect(200);
    });
  });

  describe('first sign-in', () => {
    it('phone, create a password, in; next time the password', async () => {
      const phone = randomPhone();
      const c = await add(owner, { phone });
      const local = `0${phone.slice(4)}`; // typed the local way

      const start = await mobile('start', { identifier: local }).expect(200);
      expect(start.body).toEqual({ next: 'CREATE_PASSWORD' });

      const created = await mobile('create-password', {
        identifier: local,
        password: PASSWORD,
      }).expect(200);
      expect(created.body.owner).toEqual({
        id: expect.any(String),
        name: 'Sara Haddad',
        email: null,
        locale: 'en',
      });
      const profile = await me(created.body.accessToken).expect(200);
      expect(profile.body).toMatchObject({ phone, email: null });
      expect(profile.body.garages.map((x: { id: string }) => x.id)).toEqual([g.garageId]);

      expect((await mobile('start', { identifier: phone }).expect(200)).body.next).toBe('PASSWORD');
      await mobile('login', { identifier: phone, password: PASSWORD }).expect(200);
      await mobile('login', { identifier: phone, password: 'wrong 123456' }).expect(401);

      const detail = await as(owner).get(`/v1/customers/${c.id}`).expect(200);
      expect(detail.body).toMatchObject({ appStatus: 'ACTIVE', appSince: expect.any(String) });
      const audit = await platform.auditLog.findFirst({
        where: { action: 'owner.create_password', actorId: created.body.owner.id },
      });
      expect(audit).toMatchObject({ actorType: 'OWNER', garageId: null });
    });

    it('with both, the phone and the email open the same account', async () => {
      const phone = randomPhone();
      const email = uniqueEmail();
      await add(owner, { phone, email });
      await mobile('create-password', { identifier: email, password: PASSWORD }).expect(200);
      const a = await mobile('login', { identifier: phone, password: PASSWORD }).expect(200);
      const b = await mobile('login', {
        identifier: email.toUpperCase(),
        password: PASSWORD,
      }).expect(200);
      expect(a.body.owner).toEqual(b.body.owner);
      expect(a.body.owner.email).toBe(email);
      // Apps from before step 7.23 send `email`.
      await mobile('login', { email, password: PASSWORD }).expect(200);
    });

    it('an unknown phone or email is not found, and opens nothing', async () => {
      for (const identifier of [randomPhone(), uniqueEmail()]) {
        for (const [path, body] of [
          ['start', { identifier }],
          ['create-password', { identifier, password: PASSWORD }],
        ] as const) {
          const res = await mobile(path, body).expect(404);
          expect(res.body.code).toBe('OWNER_NOT_FOUND');
        }
      }
      await mobile('start', { identifier: '12345' }).expect(400);
      await mobile('start', { identifier: 'not an email@' }).expect(400);
    });

    it('never replaces a password, also when two phones try at once', async () => {
      const phone = randomPhone();
      await add(owner, { phone });
      const tries = await Promise.all([
        mobile('create-password', { identifier: phone, password: 'first one 1' }),
        mobile('create-password', { identifier: phone, password: 'second one 2' }),
      ]);
      expect(tries.map((r) => r.status).sort()).toEqual([200, 409]);
      const late = await mobile('create-password', {
        identifier: phone,
        password: 'third one 3',
      }).expect(409);
      expect(late.body.code).toBe('PASSWORD_ALREADY_SET');
      await mobile('login', { identifier: phone, password: 'third one 3' }).expect(401);
    });

    it('the password: 8 characters, with a letter and a number, in any script', async () => {
      const phone = randomPhone();
      await add(owner, { phone });
      for (const password of ['short 1', '12345678', 'onlyletters']) {
        await mobile('create-password', { identifier: phone, password }).expect(400);
      }
      await mobile('create-password', { identifier: phone, password: 'سيارتي حمراء ٧' }).expect(
        200,
      );
    });

    it('a customer every garage removed cannot start', async () => {
      const phone = randomPhone();
      const c = await add(owner, { phone });
      await platform.garageCustomer.update({
        where: { id: c.id },
        data: { deletedAt: new Date() },
      });
      await mobile('start', { identifier: phone }).expect(404);
    });

    it('ten wrong passwords lock the person, whether typed by phone or email', async () => {
      const phone = randomPhone();
      const email = uniqueEmail();
      await add(owner, { phone, email });
      await mobile('create-password', { identifier: phone, password: PASSWORD }).expect(200);
      const person = await platform.owner.findUniqueOrThrow({ where: { phone } });
      const attempts = app.get(LoginAttemptsService);
      for (let i = 0; i < 9; i++) await attempts.recordFailure('owner', person.id);
      await mobile('login', { identifier: email, password: 'wrong 1234' }).expect(401);
      await mobile('login', { identifier: phone, password: PASSWORD }).expect(429);
    });
  });

  describe('the garage resets the password', () => {
    const account = async (extra: object = {}) => {
      const phone = randomPhone();
      const c = await add(owner, { phone, ...extra });
      const res = await mobile('create-password', {
        identifier: phone,
        password: PASSWORD,
      }).expect(200);
      return { phone, id: c.id as string, token: res.body.accessToken as string };
    };

    it('the owner and managers can; the customer is signed out and starts again', async () => {
      const c = await account();
      await as(receptionist).post(`/v1/customers/${c.id}/app-password-reset`).expect(403);
      const res = await as(manager).post(`/v1/customers/${c.id}/app-password-reset`).expect(200);
      expect(res.body).toMatchObject({ appStatus: 'NONE', appSince: null });
      await me(c.token).expect(401);
      await mobile('login', { identifier: c.phone, password: PASSWORD }).expect(401);
      expect((await mobile('start', { identifier: c.phone }).expect(200)).body.next).toBe(
        'CREATE_PASSWORD',
      );
      await mobile('create-password', { identifier: c.phone, password: 'a new one 2' }).expect(200);
      const audit = await platform.auditLog.findFirst({
        where: { action: 'customer.app_password_reset', entityId: c.id },
      });
      expect(audit).toMatchObject({ actorType: 'STAFF', garageId: g.garageId });
    });

    it('not when another garage has the customer: their records would open too', async () => {
      const c = await account();
      await add(otherOwner, { phone: c.phone });
      const res = await as(owner).post(`/v1/customers/${c.id}/app-password-reset`).expect(409);
      expect(res.body.code).toBe('PASSWORD_RESET_NOT_ALLOWED');
      await me(c.token).expect(200);
      await mobile('login', { identifier: c.phone, password: PASSWORD }).expect(200);
    });

    it('not by a manager of one branch when another branch has them; the owner can', async () => {
      const second = await addBranch(app, g.garageId, 'Second');
      const email = `bm-${randomUUID().slice(0, 8)}@test.local`;
      await platform.user.create({
        data: {
          garageId: g.garageId,
          branchId: second.id,
          email,
          name: 'Branch manager',
          role: 'MANAGER',
          locale: 'en',
          passwordHash: await app.get(PasswordService).hash('staff password 123'),
        },
      });
      const branchManager = (await staffLogin(app, email, 'staff password 123')).cookie;
      const c = await account();
      await as(branchManager).post(`/v1/customers/${c.id}/app-password-reset`).expect(404);
      await add(branchManager, { phone: c.phone });
      const res = await as(branchManager)
        .post(`/v1/customers/${c.id}/app-password-reset`)
        .expect(409);
      expect(res.body.code).toBe('PASSWORD_RESET_NOT_ALLOWED');
      await as(owner).post(`/v1/customers/${c.id}/app-password-reset`).expect(200);
    });

    it('someone without a password has nothing to reset', async () => {
      const c = await add(owner, { phone: randomPhone() });
      const res = await as(owner).post(`/v1/customers/${c.id}/app-password-reset`).expect(409);
      expect(res.body.code).toBe('OWNER_HAS_NO_PASSWORD');
    });
  });

  describe('forgot password, and the emailed link', () => {
    it('by phone or email, to the login email; the link works once', async () => {
      const phone = randomPhone();
      const email = uniqueEmail();
      await add(owner, { phone, email });
      await mobile('create-password', { identifier: phone, password: PASSWORD }).expect(200);
      await mobile('forgot-password', { identifier: phone }).expect(202);
      const person = await platform.owner.findUniqueOrThrow({ where: { phone } });
      const token = await latestOwnerLinkToken(app, person.id);
      await mobile('set-password', { token, password: 'short' }).expect(400);
      const saved = await mobile('set-password', { token, password: 'emailed one 1' }).expect(200);
      expect(saved.body).toEqual({ email });
      expect((await mobile('set-password', { token, password: 'again 1234' })).body.code).toBe(
        'INVALID_LINK',
      );
      await mobile('login', { identifier: phone, password: 'emailed one 1' }).expect(200);
    });

    it('someone without an email gets the same answer, and nothing is sent', async () => {
      const phone = randomPhone();
      await add(owner, { phone });
      await mobile('create-password', { identifier: phone, password: PASSWORD }).expect(200);
      await mobile('forgot-password', { identifier: phone }).expect(202);
      const person = await platform.owner.findUniqueOrThrow({ where: { phone } });
      expect(await platform.notification.count({ where: { ownerId: person.id } })).toBe(0);
    });

    it('an expired link is refused', async () => {
      const email = uniqueEmail();
      await add(owner, { email });
      await mobile('forgot-password', { identifier: email }).expect(202);
      const person = await platform.owner.findUniqueOrThrow({ where: { email } });
      const token = await latestOwnerLinkToken(app, person.id);
      await platform.owner.update({
        where: { id: person.id },
        data: { inviteExpiresAt: new Date(Date.now() - 1000) },
      });
      const res = await mobile('set-password', { token, password: PASSWORD }).expect(400);
      expect(res.body.code).toBe('INVALID_LINK');
    });
  });

  describe('what another garage learns', () => {
    it('adding someone by email never shows the phone another garage has', async () => {
      const phone = randomPhone();
      const email = uniqueEmail();
      await add(owner, { phone, email });
      const theirs = await as(otherOwner)
        .post('/v1/customers', { name: 'By Email', email })
        .expect(201);
      expect(theirs.body).toMatchObject({ phone: null, email });
      for (const url of [
        `/v1/customers/${theirs.body.id}`,
        '/v1/customers?pageSize=50',
        '/v1/search?q=',
      ]) {
        const res = await as(otherOwner).get(url).expect(200);
        expect(JSON.stringify(res.body)).not.toContain(phone);
      }
      for (const url of ['/v1/customers', '/v1/search']) {
        const res = await as(otherOwner)
          .get(`${url}?q=${phone.slice(-6)}`)
          .expect(200);
        expect(res.body.total).toBe(0);
      }
      // A wrong guess says no more than a used number; the right one is theirs to see.
      const guess = await as(otherOwner)
        .patch(`/v1/customers/${theirs.body.id}`, { phone: randomPhone() })
        .expect(409);
      expect(guess.body.code).toBe('PHONE_NOT_AVAILABLE');
      const right = await as(otherOwner)
        .patch(`/v1/customers/${theirs.body.id}`, { phone })
        .expect(200);
      expect(right.body.phone).toBe(phone);

      // One person: one account with both garages.
      const s = await mobile('create-password', { identifier: email, password: PASSWORD }).expect(
        200,
      );
      expect((await me(s.body.accessToken)).body.garages).toHaveLength(2);
    });

    it('an email another person signs in with stays a contact email', async () => {
      const email = uniqueEmail();
      const first = await add(owner, { phone: randomPhone(), email });
      const second = await add(owner, { phone: randomPhone(), email });
      expect(second.id).not.toBe(first.id);
      expect(second.email).toBe(email);
      const s = await mobile('create-password', { identifier: email, password: PASSWORD }).expect(
        200,
      );
      expect((await me(s.body.accessToken)).body.phone).toBe(first.phone);
    });

    it('a garage changes only the login it entered, and never one with a password', async () => {
      const phone = randomPhone();
      const mine = uniqueEmail();
      const c = await add(owner, { phone, email: mine });
      const theirs = await add(otherOwner, { phone });
      await as(otherOwner)
        .patch(`/v1/customers/${theirs.id}`, { email: uniqueEmail() })
        .expect(200);
      const login = async () =>
        (await platform.owner.findUniqueOrThrow({ where: { phone } })).email;
      expect(await login()).toBe(mine);
      const corrected = uniqueEmail();
      await as(owner).patch(`/v1/customers/${c.id}`, { email: corrected }).expect(200);
      expect(await login()).toBe(corrected);
      await mobile('create-password', { identifier: phone, password: PASSWORD }).expect(200);
      await as(owner).patch(`/v1/customers/${c.id}`, { email: uniqueEmail() }).expect(200);
      expect(await login()).toBe(corrected);
    });
  });
});
