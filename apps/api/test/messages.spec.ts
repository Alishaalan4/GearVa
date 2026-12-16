// Step 7.26 (flow.md 9.7, 9.8): messages staff send to the owner app and by email, from the
// customer, the visit and the reminder list. WhatsApp itself is whatsapp.spec.ts.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { CustomerMessages, ReminderAttentionItem, VisitDetail } from '@gearva/contracts';
import type { PrismaClient } from '@gearva/database';
import request from 'supertest';
import { PlatformDb } from '../src/common/db/platform-db';
import { RemindersService } from '../src/reminders/reminders.service';
import { createTestApp } from './helpers/app';
import { waitFor } from './helpers/garages';
import { OWNER_PASSWORD, ownerLogin } from './helpers/owners';
import {
  type TestStaffGarage,
  createGarageWithOwner,
  randomPhone,
  signInAsStaff,
  staffLogin,
} from './helpers/staff';

describe('Messages to the app and by email (step 7.26)', () => {
  let app: INestApplication;
  let platform: PrismaClient;
  let g: TestStaffGarage;
  let owner: string;
  let mechanic: string;
  let oilId: string;

  const http = () => request(app.getHttpServer());
  const as = (cookie: string) => ({
    get: (url: string) => http().get(url).set('Cookie', cookie),
    post: (url: string, body?: object) => http().post(url).set('Cookie', cookie).send(body),
  });

  /** A customer with a car and one finished, unpaid oil change whose reminder is overdue. */
  async function customer({ email = false, app: usesApp = false } = {}) {
    const phone = randomPhone();
    const address = `msg-${randomUUID().slice(0, 8)}@test.local`;
    const c = (
      await as(owner)
        .post('/v1/customers', { name: 'Nadim', phone, ...(email ? { email: address } : {}) })
        .expect(201)
    ).body as { id: string };
    const car = (
      await as(owner)
        .post(`/v1/customers/${c.id}/vehicles`, {
          plate: `M ${randomUUID().slice(0, 6)}`,
          make: 'Kia',
          model: 'Rio',
          distanceUnit: 'KM',
          odometer: 50_000,
        })
        .expect(201)
    ).body as { id: string };
    const visit = (
      await as(owner)
        .post('/v1/visits/quick', {
          vehicleId: car.id,
          odometer: 50_100,
          services: [{ serviceTypeId: oilId, unitPriceCents: 4000 }],
        })
        .expect(201)
    ).body as VisitDetail;
    const reminder = await platform.reminder.findFirstOrThrow({ where: { vehicleId: car.id } });
    await platform.reminder.update({
      where: { id: reminder.id },
      data: { nextDueKm: 50_000, nextDueDate: null },
    });
    let token = '';
    if (usesApp) {
      await http()
        .post('/mobile/v1/auth/create-password')
        .send({ identifier: phone, password: OWNER_PASSWORD })
        .expect(200);
      token = (await ownerLogin(app, phone)).accessToken;
    }
    return {
      id: c.id,
      email: address,
      carId: car.id,
      visitId: visit.id,
      invoiceId: visit.invoice?.id as string,
      reminderId: reminder.id,
      inbox: async () =>
        (
          await http()
            .get('/mobile/v1/notifications')
            .set('Authorization', `Bearer ${token}`)
            .expect(200)
        ).body.items,
    };
  }

  const sent = (ids: string[]) =>
    waitFor(async () => {
      const rows = await platform.notification.findMany({
        where: { id: { in: ids } },
        orderBy: { channel: 'asc' },
      });
      return rows.every((r) => r.status !== 'QUEUED') ? rows : null;
    });
  const reminderOf = async (reminderId: string) =>
    (
      (await as(owner).get('/v1/reminders/attention?pageSize=50').expect(200)).body
        .items as ReminderAttentionItem[]
    ).find((i) => i.reminderId === reminderId);

  beforeAll(async () => {
    app = await createTestApp();
    platform = app.get(PlatformDb).client;
    g = await createGarageWithOwner(app);
    owner = (await staffLogin(app, g.ownerEmail, g.password)).cookie;
    mechanic = (await signInAsStaff(app, g, 'MECHANIC')).cookie;
    oilId = (
      await platform.serviceType.findFirstOrThrow({ where: { garageId: null, code: 'OIL_CHANGE' } })
    ).id;
  });

  afterAll(() => app.close());

  it('says where each customer can be reached', async () => {
    const both = await customer({ email: true, app: true });
    const none = await customer();
    const to = async (id: string) =>
      ((await as(owner).get(`/v1/customers/${id}/messages`).expect(200)).body as CustomerMessages)
        .to;
    expect(await to(both.id)).toMatchObject({ app: true, email: both.email });
    expect(await to(none.id)).toMatchObject({ app: false, email: null });
    expect((await to(none.id)).phone).toMatch(/^961\d+$/);
  });

  it('sends the text as staff left it, to the app and by email at once', async () => {
    const c = await customer({ email: true, app: true });
    const text = 'Hello Nadim, your Rio is ready.\nCome before 6 😊';
    const res = await as(owner)
      .post(`/v1/customers/${c.id}/messages`, {
        template: 'CAR_READY',
        visitId: c.visitId,
        text,
        sendBy: ['APP', 'EMAIL'],
      })
      .expect(200);
    expect(res.body.notificationIds).toHaveLength(2);
    const rows = await sent(res.body.notificationIds);
    expect(rows.map((r) => [r.channel, r.status, r.type, r.branchId])).toEqual([
      ['EMAIL', 'SENT', 'CAR_READY', g.branchId],
      ['IN_APP', 'SENT', 'CAR_READY', g.branchId],
    ]);
    expect(rows[0]?.recipient).toBe(c.email);

    const [item] = await c.inbox();
    expect(item).toMatchObject({
      type: 'CAR_READY',
      title: expect.stringContaining('[test] Garage'),
      body: text,
      ref: { type: 'vehicle', id: c.carId },
      readAt: null,
    });
    const audit = await platform.auditLog.findFirst({
      where: { action: 'customer.message', entityId: c.id },
    });
    expect(audit).toMatchObject({ actorType: 'STAFF', garageId: g.garageId });
    // The log shows that it was sent, never the words.
    const log = await as(owner).get('/v1/notifications?pageSize=50').expect(200);
    expect(JSON.stringify(log.body)).toContain(rows[0]?.id);
    expect(JSON.stringify(log.body)).not.toContain('Come before 6');
  });

  it('the invoice message opens the invoice in the app', async () => {
    const c = await customer({ app: true });
    const res = await as(owner)
      .post(`/v1/customers/${c.id}/messages`, {
        template: 'INVOICE_READY',
        visitId: c.visitId,
        text: 'Your invoice is ready',
        sendBy: ['APP'],
      })
      .expect(200);
    await sent(res.body.notificationIds);
    expect((await c.inbox())[0].ref).toEqual({ type: 'invoice', id: c.invoiceId });
  });

  it('refuses a way that does not exist, and sends nothing at all then', async () => {
    const c = await customer({ email: true });
    const before = await platform.notification.count({ where: { garageId: g.garageId } });
    const res = await as(owner)
      .post(`/v1/customers/${c.id}/messages`, {
        template: 'FREE',
        text: 'Hello',
        sendBy: ['EMAIL', 'APP'],
      })
      .expect(409);
    expect(res.body.code).toBe('MESSAGE_CHANNEL_MISSING');
    expect(await platform.notification.count({ where: { garageId: g.garageId } })).toBe(before);
  });

  it('checks the text, the ways, the template and the role', async () => {
    const c = await customer({ email: true });
    const post = (body: object, cookie = owner) =>
      as(cookie).post(`/v1/customers/${c.id}/messages`, {
        template: 'FREE',
        text: 'Hello',
        sendBy: ['EMAIL'],
        ...body,
      });
    await post({ text: '   ' }).expect(400);
    await post({ text: 'x'.repeat(1001) }).expect(400);
    await post({ sendBy: [] }).expect(400);
    await post({ sendBy: ['WHATSAPP'] }).expect(400);
    await post({ template: 'CAR_READY' }).expect(400); // needs a visit
    await post({}, mechanic).expect(403);
  });

  describe('reminders', () => {
    it('to the app: counted at once, off the "To send" list, with the date', async () => {
      const c = await customer({ app: true });
      const before = await reminderOf(c.reminderId);
      expect(before).toMatchObject({ round: 1, lastNotifiedAt: null });
      expect(before?.message.to).toMatchObject({ app: true, email: null });
      const res = await as(owner)
        .post(`/v1/reminders/${c.reminderId}/message`, {
          text: before?.message.text,
          sendBy: ['APP'],
          round: 1,
        })
        .expect(200);
      await sent(res.body.notificationIds);
      const after = await reminderOf(c.reminderId);
      expect(after).toMatchObject({ round: null, lastNotifiedAt: expect.any(String) });
      expect((await c.inbox())[0]).toMatchObject({
        type: 'SERVICE_REMINDER',
        ref: { type: 'vehicle', id: c.carId },
      });
      await as(mechanic)
        .post(`/v1/reminders/${c.reminderId}/message`, { text: 'x', sendBy: ['APP'] })
        .expect(403);
    });

    it('by email: counted once when sent, also together with the app', async () => {
      const c = await customer({ email: true, app: true });
      const res = await as(owner)
        .post(`/v1/reminders/${c.reminderId}/message`, {
          text: 'Time for your oil change',
          sendBy: ['EMAIL', 'APP'],
          round: 1,
        })
        .expect(200);
      await sent(res.body.notificationIds);
      const row = await platform.reminder.findUniqueOrThrow({ where: { id: c.reminderId } });
      expect(row).toMatchObject({ notifyCount: 1, status: 'SENT' });
    });

    it('another message later is sent and counts nothing', async () => {
      const c = await customer({ email: true });
      const send = (round?: number) =>
        as(owner)
          .post(`/v1/reminders/${c.reminderId}/message`, {
            text: 'Oil change',
            sendBy: ['EMAIL'],
            ...(round ? { round } : {}),
          })
          .expect(200);
      await sent((await send(1)).body.notificationIds);
      await sent((await send(1)).body.notificationIds); // an old page: the same round again
      await sent((await send()).body.notificationIds);
      const row = await platform.reminder.findUniqueOrThrow({ where: { id: c.reminderId } });
      expect(row.notifyCount).toBe(1);
    });

    it('the list shows when they last got one, counted or not', async () => {
      const c = await customer({ email: true, app: true });
      expect((await reminderOf(c.reminderId))?.lastNotifiedAt).toBeNull();
      const app1 = await as(owner)
        .post(`/v1/reminders/${c.reminderId}/message`, { text: 'Oil', sendBy: ['APP'] })
        .expect(200);
      await sent(app1.body.notificationIds);
      const first = (await reminderOf(c.reminderId))?.lastNotifiedAt as string;
      expect(first).toEqual(expect.any(String));
      await as(owner)
        .post(`/v1/customers/${c.id}/whatsapp-sent`, { template: 'SERVICE_DUE' })
        .expect(200);
      const later = (await reminderOf(c.reminderId))?.lastNotifiedAt as string;
      expect(Date.parse(later)).toBeGreaterThan(Date.parse(first));
    });

    it('goes out at night and over the monthly limit: staff chose to send it', async () => {
      const c = await customer({ email: true });
      // A garage where it is now about 2 at night.
      let offset = (((2 - new Date().getUTCHours()) % 24) + 24) % 24;
      if (offset > 12) offset -= 24;
      const timezone =
        offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
      const { timezone: before } = await platform.garage.findUniqueOrThrow({
        where: { id: g.garageId },
      });
      await platform.garage.update({ where: { id: g.garageId }, data: { timezone } });
      try {
        const res = await as(owner)
          .post(`/v1/reminders/${c.reminderId}/message`, { text: 'Now please', sendBy: ['EMAIL'] })
          .expect(200);
        expect((await sent(res.body.notificationIds))[0]?.status).toBe('SENT');
      } finally {
        await platform.garage.update({ where: { id: g.garageId }, data: { timezone: before } });
      }
    });

    it('not to someone who turned reminders off', async () => {
      const c = await customer({ email: true });
      await platform.garageCustomer.update({
        where: { id: c.id },
        data: { remindersOptOut: true },
      });
      await as(owner)
        .post(`/v1/reminders/${c.reminderId}/message`, { text: 'x', sendBy: ['EMAIL'] })
        .expect(404);
    });

    it('the automatic scan does not send the same round again', async () => {
      const c = await customer({ email: true });
      const res = await as(owner)
        .post(`/v1/reminders/${c.reminderId}/message`, {
          text: 'Oil change',
          sendBy: ['EMAIL'],
          round: 1,
        })
        .expect(200);
      await sent(res.body.notificationIds);
      const reminders = app.get(RemindersService);
      const due = await reminders.inGarage(g.garageId, () => reminders.dueNow());
      expect(due.map((d) => d.reminder.id)).not.toContain(c.reminderId);
    });
  });
});
