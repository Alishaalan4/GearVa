// Step 7.27 (flow.md 10): offers of one branch, and sending an offer to the customers in the
// owner app and by email. Isolation between garages: tenancy.spec.ts.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { OfferAudience, OfferItem } from '@gearva/contracts';
import type { PrismaClient } from '@gearva/database';
import request from 'supertest';
import { PasswordService } from '../src/auth/password.service';
import { PlatformDb } from '../src/common/db/platform-db';
import { ENV, type Env } from '../src/config/env';
import { NotificationsService } from '../src/notifications/notifications.service';
import { createTestApp } from './helpers/app';
import { waitFor } from './helpers/garages';
import { OWNER_PASSWORD, ownerLogin } from './helpers/owners';
import {
  type TestStaffGarage,
  addBranch,
  createGarageWithOwner,
  randomPhone,
  signInAsStaff,
  staffLogin,
} from './helpers/staff';

/** A zone whose clock now shows about `hour` o'clock. */
function zoneAt(hour: number): string {
  let offset = (((hour - new Date().getUTCHours()) % 24) + 24) % 24;
  if (offset > 12) offset -= 24;
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
}

describe('Sending an offer (step 7.27)', () => {
  let app: INestApplication;
  let platform: PrismaClient;
  let env: Env;
  let g: TestStaffGarage;
  let owner: string;
  let manager1: string;
  let manager2: string;
  let branch2: string;

  const http = () => request(app.getHttpServer());
  const as = (cookie: string) => ({
    get: (url: string) => http().get(url).set('Cookie', cookie),
    post: (url: string, body?: object) => http().post(url).set('Cookie', cookie).send(body),
    patch: (url: string, body: object) => http().patch(url).set('Cookie', cookie).send(body),
  });

  async function branchManager(branchId: string): Promise<string> {
    const email = `bm-${randomUUID().slice(0, 8)}@test.local`;
    await platform.user.create({
      data: {
        garageId: g.garageId,
        branchId,
        email,
        name: 'Branch manager',
        role: 'MANAGER',
        locale: 'en',
        passwordHash: await app.get(PasswordService).hash('staff password 123'),
      },
    });
    return (await staffLogin(app, email, 'staff password 123')).cookie;
  }

  /** A customer added by this person, with an email and, if asked, the app. */
  async function customer(cookie: string, { email = true, usesApp = true } = {}) {
    const phone = randomPhone();
    const address = `offer-${randomUUID().slice(0, 8)}@test.local`;
    const { id } = (
      await as(cookie)
        .post('/v1/customers', { name: 'Rana', phone, ...(email ? { email: address } : {}) })
        .expect(201)
    ).body as { id: string };
    let token = '';
    if (usesApp) {
      await http()
        .post('/mobile/v1/auth/create-password')
        .send({ identifier: phone, password: OWNER_PASSWORD })
        .expect(200);
      token = (await ownerLogin(app, phone)).accessToken;
    }
    const { ownerId } = await platform.garageCustomer.findUniqueOrThrow({ where: { id } });
    const read = async (url: string) =>
      (await http().get(url).set('Authorization', `Bearer ${token}`).expect(200)).body;
    return {
      id,
      ownerId,
      email: address,
      offers: async () => ((await read('/mobile/v1/offers')) as { id: string }[]).map((o) => o.id),
      inbox: async () => (await read('/mobile/v1/notifications')).items,
      image: (offerId: string) =>
        http().get(`/mobile/v1/offers/${offerId}/image`).set('Authorization', `Bearer ${token}`),
    };
  }

  const newOffer = async (cookie: string, extra: object = {}) =>
    (
      await as(cookie)
        .post('/v1/offers', {
          title: '15% off brakes',
          body: 'This month only.',
          discountType: 'PERCENT',
          discountValue: 15,
          ...extra,
        })
        .expect(201)
    ).body as OfferItem;
  const audience = async (cookie: string, id: string, query = '') =>
    (await as(cookie).get(`/v1/offers/${id}/audience${query}`).expect(200)).body as OfferAudience;
  const send = (cookie: string, id: string, body: object = { sendBy: ['APP', 'EMAIL'] }) =>
    as(cookie).post(`/v1/offers/${id}/send`, body);
  const rowsOf = (offerId: string) =>
    platform.notification.findMany({ where: { refId: offerId }, orderBy: { channel: 'asc' } });
  const settled = (offerId: string) =>
    waitFor(async () => {
      const rows = await rowsOf(offerId);
      return rows.length > 0 && rows.every((r) => r.status !== 'QUEUED') ? rows : null;
    });
  const held = (offerId: string) =>
    waitFor(async () => {
      const rows = await rowsOf(offerId);
      return rows.length > 0 && rows.every((r) => r.scheduledFor) ? rows : null;
    });

  beforeAll(async () => {
    // Its own queues: another test file's worker has another email limit.
    process.env.QUEUE_PREFIX = `test-offers-${randomUUID()}`;
    app = await createTestApp();
    platform = app.get(PlatformDb).client;
    env = app.get<Env>(ENV);
    // Other test files send offers too: no shared limit unless a test sets one.
    env.OFFER_EMAILS_PER_DAY = 1_000_000;
  });

  /** A clean garage with two branches for each test, where it is midday. */
  beforeEach(async () => {
    g = await createGarageWithOwner(app);
    await platform.garage.update({ where: { id: g.garageId }, data: { timezone: zoneAt(13) } });
    owner = (await staffLogin(app, g.ownerEmail, g.password)).cookie;
    branch2 = (await addBranch(app, g.garageId, 'Second')).id;
    manager1 = await branchManager(g.branchId);
    manager2 = await branchManager(branch2);
  });

  afterAll(() => app.close());

  describe('an offer of one branch', () => {
    it('a branch manager makes offers for their branch, and others do not see them', async () => {
      const mine = await newOffer(manager2);
      expect(mine).toMatchObject({ branch: { id: branch2, name: 'Second' }, canEdit: true });
      await as(manager1).get(`/v1/offers/${mine.id}`).expect(404);
      await as(manager1).patch(`/v1/offers/${mine.id}`, { title: 'Mine now' }).expect(404);
      await send(manager1, mine.id).expect(404);
      const list = await as(manager1).get('/v1/offers').expect(200);
      expect(list.body.total).toBe(0);
      expect((await as(owner).get(`/v1/offers/${mine.id}`).expect(200)).body.canEdit).toBe(true);
      await as(manager2)
        .post('/v1/offers', {
          title: 'Not here',
          discountType: 'PERCENT',
          discountValue: 5,
          branchId: g.branchId,
        })
        .expect(403);
    });

    it('a garage-wide offer is read-only for a branch manager', async () => {
      const all = await newOffer(owner);
      expect(all.branch).toBeNull();
      const seen = await as(manager2).get(`/v1/offers/${all.id}`).expect(200);
      expect(seen.body.canEdit).toBe(false);
      await as(manager2).patch(`/v1/offers/${all.id}`, { isActive: false }).expect(403);
    });

    it('the owner picks a branch of the garage, not of another', async () => {
      expect((await newOffer(owner, { branchId: branch2 })).branch?.id).toBe(branch2);
      const other = await createGarageWithOwner(app);
      await as(owner)
        .post('/v1/offers', {
          title: 'Elsewhere',
          discountType: 'PERCENT',
          discountValue: 5,
          branchId: other.branchId,
        })
        .expect(404);
    });

    it('shows in the app only to customers of that branch', async () => {
      const first = await customer(manager1);
      const second = await customer(manager2);
      const all = await newOffer(owner);
      const only2 = await newOffer(manager2);
      await http()
        .post(`/v1/offers/${only2.id}/image`)
        .set('Cookie', manager2)
        .attach('file', Buffer.from('89504e470d0a1a0a0000', 'hex'), 'o.png')
        .expect(200);
      expect(await first.offers()).toEqual([all.id]);
      expect(await second.offers()).toEqual([only2.id, all.id]);
      await first.image(only2.id).expect(404);
      await second.image(only2.id).expect(200);
    });
  });

  describe('sending', () => {
    it('reaches the app and the email, and the app opens the offer', async () => {
      const both = await customer(owner);
      const onlyEmail = await customer(owner, { usesApp: false });
      const none = await customer(owner, { email: false, usesApp: false });
      const o = await newOffer(owner);
      expect(await audience(owner, o.id)).toMatchObject({
        customers: 3,
        optedOut: 0,
        app: { total: 1, fresh: 1 },
        email: { total: 2, fresh: 2 },
      });
      const res = await send(owner, o.id).expect(200);
      expect(res.body).toEqual({ id: o.id, app: 1, email: 2 });
      const rows = await settled(o.id);
      expect(rows.map((r) => [r.channel, r.status, r.type])).toEqual([
        ['EMAIL', 'SENT', 'OFFER'],
        ['EMAIL', 'SENT', 'OFFER'],
        ['IN_APP', 'SENT', 'OFFER'],
      ]);
      expect(rows.map((r) => r.ownerId)).not.toContain(none.ownerId);
      expect(rows.map((r) => r.recipient)).toEqual(
        expect.arrayContaining([both.email, onlyEmail.email]),
      );
      expect((await both.inbox())[0]).toMatchObject({
        type: 'OFFER',
        title: '15% off brakes',
        body: expect.stringContaining('This month only.'),
        ref: { type: 'offer', id: o.id },
      });
      const after = await as(owner).get(`/v1/offers/${o.id}`).expect(200);
      expect(after.body.sent).toEqual({ app: 1, email: 2, waiting: 0 });
      expect(
        await platform.auditLog.count({ where: { action: 'offer.send', entityId: o.id } }),
      ).toBe(1);
    });

    it('again reaches only who is new', async () => {
      await customer(owner);
      const o = await newOffer(owner);
      await send(owner, o.id).expect(200);
      await settled(o.id);
      expect((await send(owner, o.id).expect(200)).body).toMatchObject({ app: 0, email: 0 });
      await customer(owner);
      expect((await audience(owner, o.id)).email).toEqual({ total: 2, fresh: 1 });
      expect((await send(owner, o.id).expect(200)).body).toMatchObject({ app: 1, email: 1 });
    });

    it('a branch manager reaches only their branch; an owner all, or one branch', async () => {
      const first = await customer(manager1);
      const second = await customer(manager2);
      const o = await newOffer(owner);
      expect((await audience(manager2, o.id)).customers).toBe(1);
      // Naming the other branch changes nothing.
      expect((await audience(manager2, o.id, `?branchId=${g.branchId}`)).customers).toBe(1);
      expect((await audience(owner, o.id)).customers).toBe(2);
      await send(manager2, o.id, { sendBy: ['APP'], branchId: g.branchId }).expect(200);
      expect((await settled(o.id)).map((r) => [r.ownerId, r.branchId])).toEqual([
        [second.ownerId, branch2],
      ]);
      await send(owner, o.id, { sendBy: ['APP'], branchId: g.branchId }).expect(200);
      expect((await rowsOf(o.id)).map((r) => r.ownerId).sort()).toEqual(
        [first.ownerId, second.ownerId].sort(),
      );
      // A branch's offer never leaves the branch, whoever sends it.
      const only2 = await newOffer(manager2);
      expect((await audience(owner, only2.id, `?branchId=${g.branchId}`)).customers).toBe(1);
    });

    it('not to who turned offers off, and one email per address', async () => {
      const off = await customer(owner);
      await platform.garageCustomer.update({
        where: { id: off.id },
        data: { marketingOptOut: true },
      });
      const a = await customer(owner, { usesApp: false });
      const b = await customer(owner, { usesApp: false });
      await platform.garageCustomer.update({
        where: { id: b.id },
        data: { email: a.email.toUpperCase() },
      });
      await platform.owner.update({ where: { id: b.ownerId }, data: { email: null } });
      const o = await newOffer(owner);
      expect(await audience(owner, o.id)).toMatchObject({
        customers: 2,
        optedOut: 1,
        email: { total: 1, fresh: 1 },
      });
      expect((await send(owner, o.id).expect(200)).body).toMatchObject({ app: 0, email: 1 });
    });

    it('only an offer customers see now, by owners and managers', async () => {
      const o = await newOffer(owner, { isActive: false });
      expect((await send(owner, o.id).expect(409)).body.code).toBe('OFFER_NOT_ACTIVE');
      await as(owner).patch(`/v1/offers/${o.id}`, { isActive: true }).expect(200);
      await send(owner, o.id, { sendBy: [] }).expect(400);
      await send(owner, o.id, { sendBy: ['WHATSAPP'] }).expect(400);
      const { cookie } = await signInAsStaff(app, g, 'RECEPTIONIST');
      await send(cookie, o.id).expect(403);
      await as(cookie).get(`/v1/offers/${o.id}/audience`).expect(403);
    });
  });

  describe('what waits', () => {
    it('never at night; an edit reaches the waiting message', async () => {
      await platform.garage.update({ where: { id: g.garageId }, data: { timezone: zoneAt(2) } });
      await customer(owner);
      const o = await newOffer(owner);
      await send(owner, o.id).expect(200);
      const rows = await held(o.id);
      expect(rows.every((r) => r.status === 'QUEUED')).toBe(true);
      expect(Number(rows[0]?.scheduledFor)).toBeGreaterThan(Date.now());
      const edited = await as(owner)
        .patch(`/v1/offers/${o.id}`, { title: '20% off brakes', discountValue: 20 })
        .expect(200);
      expect(edited.body.sent).toEqual({ app: 0, email: 0, waiting: 2 });
      for (const r of await rowsOf(o.id)) {
        expect(r.payload).toMatchObject({ title: '20% off brakes', discountValue: 20 });
      }
    });

    it('emails over the daily limit wait; the app does not', async () => {
      env.OFFER_EMAILS_PER_DAY = 0;
      try {
        await customer(owner);
        const o = await newOffer(owner);
        await send(owner, o.id).expect(200);
        const rows = await waitFor(async () => {
          const found = await rowsOf(o.id);
          return found[0]?.scheduledFor && found[1]?.status === 'SENT' ? found : null;
        });
        expect(rows.map((r) => [r.channel, r.status])).toEqual([
          ['EMAIL', 'QUEUED'],
          ['IN_APP', 'SENT'],
        ]);
      } finally {
        env.OFFER_EMAILS_PER_DAY = 1_000_000;
      }
    });

    it('switched off before it went: skipped, and can be sent again later', async () => {
      await customer(owner, { usesApp: false });
      const o = await newOffer(owner);
      const service = app.get(NotificationsService);
      const dispatch = jest.spyOn(service, 'dispatch').mockResolvedValue(undefined);
      await send(owner, o.id).expect(200);
      dispatch.mockRestore();
      await as(owner).patch(`/v1/offers/${o.id}`, { isActive: false }).expect(200);
      const [row] = await rowsOf(o.id);
      await service.dispatch(row as NonNullable<typeof row>);
      expect((await settled(o.id))[0]?.status).toBe('SKIPPED');
      await as(owner).patch(`/v1/offers/${o.id}`, { isActive: true }).expect(200);
      expect((await send(owner, o.id).expect(200)).body.email).toBe(1);
    });
  });
});
