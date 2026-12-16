// Step 7.24 (flow.md 2.1, 2.2): staff by phone or email, signing in with either, and
// one-time links that the garage owner or a super admin sends from their own WhatsApp.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { PrismaClient } from '@gearva/database';
import request from 'supertest';
import { LoginAttemptsService } from '../src/auth/login-attempts.service';
import { PlatformDb } from '../src/common/db/platform-db';
import { signInAsNewAdmin } from './helpers/admin';
import { createTestApp } from './helpers/app';
import {
  type TestStaffGarage,
  createGarageWithOwner,
  randomPhone,
  staffLogin,
} from './helpers/staff';

const PASSWORD = 'staff password 24';

describe('Staff by phone, links by WhatsApp (step 7.24)', () => {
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
  const uniqueEmail = () => `staff-${randomUUID().slice(0, 8)}@test.local`;
  const person = (extra: object) => ({
    name: 'Rami Staff',
    role: 'MANAGER',
    branchId: null,
    locale: 'en',
    ...extra,
  });
  const linkIn = (text: string) => new URL(text.slice(text.indexOf('http')).trim());
  const setPassword = (link: URL, password = PASSWORD) =>
    http()
      .post('/v1/auth/set-password')
      .send({ token: link.searchParams.get('token'), password });
  const login = (body: object) => http().post('/v1/auth/login').send(body);

  beforeAll(async () => {
    app = await createTestApp();
    platform = app.get(PlatformDb).client;
    g = await createGarageWithOwner(app);
    owner = (await staffLogin(app, g.ownerEmail, g.password)).cookie;
  });

  afterAll(() => app.close());

  it('adds someone with only a phone: the WhatsApp message, the password, the sign-in', async () => {
    const phone = randomPhone();
    const added = await as(owner)
      .post('/v1/users', person({ phone: `0${phone.slice(4)}` }))
      .expect(201);
    expect(added.body).toMatchObject({ phone, email: null, hasPassword: false });
    expect(added.body.whatsapp.phone).toBe(phone.slice(1));
    expect(added.body.whatsapp.text).toContain('Hello Rami Staff');
    const link = linkIn(added.body.whatsapp.text);
    expect(link.pathname).toBe('/set-password');

    const done = await setPassword(link).expect(200);
    expect(done.body).toMatchObject({ id: added.body.id, email: null, role: 'MANAGER' });
    // Once only.
    expect((await setPassword(link).expect(400)).body.code).toBe('INVALID_LINK');
    await login({ identifier: phone, password: PASSWORD }).expect(200);
    await login({ identifier: `0${phone.slice(4)}`, password: PASSWORD }).expect(200);
    await login({ identifier: phone, password: 'wrong password' }).expect(401);
  });

  it('the log says a WhatsApp link was sent and never holds the link', async () => {
    const phone = randomPhone();
    const added = await as(owner).post('/v1/users', person({ phone })).expect(201);
    const token = linkIn(added.body.whatsapp.text).searchParams.get('token') as string;
    const row = await platform.notification.findFirstOrThrow({ where: { userId: added.body.id } });
    expect(row).toMatchObject({
      channel: 'WHATSAPP',
      type: 'INVITE',
      status: 'SENT',
      recipient: phone,
    });
    expect(JSON.stringify(row)).not.toContain(token);
    const audits = await platform.auditLog.findMany({ where: { entityId: added.body.id } });
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain(token);
    const list = await as(owner).get('/v1/users?pageSize=50').expect(200);
    expect(JSON.stringify(list.body)).not.toContain(token);
    const log = await as(owner).get('/v1/notifications?pageSize=50').expect(200);
    expect(JSON.stringify(log.body)).not.toContain(token);
  });

  it('needs a phone or an email, and the one the link goes by', async () => {
    for (const body of [
      {},
      { phone: '', email: '' },
      { phone: randomPhone(), sendBy: 'EMAIL' },
      { email: uniqueEmail(), sendBy: 'WHATSAPP' },
      { phone: '123' },
    ]) {
      const res = await as(owner).post('/v1/users', person(body)).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    }
  });

  it('with both: email unless WhatsApp is chosen, and either signs in', async () => {
    const phone = randomPhone();
    const email = uniqueEmail();
    const byEmail = await as(owner).post('/v1/users', person({ phone, email })).expect(201);
    expect(byEmail.body.whatsapp).toBeNull();
    const again = await as(owner)
      .post(`/v1/users/${byEmail.body.id}/invite`, { sendBy: 'WHATSAPP' })
      .expect(200);
    await setPassword(linkIn(again.body.whatsapp.text)).expect(200);
    await login({ identifier: phone, password: PASSWORD }).expect(200);
    await login({ identifier: email, password: PASSWORD }).expect(200);
    await login({ email, password: PASSWORD }).expect(200); // pages from before
    // One lockout for the person, whichever they type.
    const attempts = app.get(LoginAttemptsService);
    for (let i = 0; i < 9; i++) await attempts.recordFailure('staff', byEmail.body.id);
    await login({ identifier: email, password: 'wrong password' }).expect(401);
    await login({ identifier: phone, password: PASSWORD }).expect(429);
    await attempts.clear('staff', byEmail.body.id);
  });

  it('a reset by WhatsApp ends the old password; a new link ends the older one', async () => {
    const phone = randomPhone();
    const added = await as(owner).post('/v1/users', person({ phone })).expect(201);
    await setPassword(linkIn(added.body.whatsapp.text)).expect(200);
    const url = `/v1/users/${added.body.id}/password-reset`;
    const first = await as(owner).post(url).expect(200);
    const second = await as(owner).post(url, { sendBy: 'WHATSAPP' }).expect(200);
    expect((await setPassword(linkIn(first.body.whatsapp.text)).expect(400)).body.code).toBe(
      'INVALID_LINK',
    );
    await setPassword(linkIn(second.body.whatsapp.text), 'another password 1').expect(200);
    await login({ identifier: phone, password: PASSWORD }).expect(401);
    await login({ identifier: phone, password: 'another password 1' }).expect(200);
    const noEmail = await as(owner).post(url, { sendBy: 'EMAIL' }).expect(409);
    expect(noEmail.body.code).toBe('LINK_CONTACT_MISSING');
  });

  it('a phone or email belongs to one account in all of Gearva', async () => {
    const phone = randomPhone();
    const email = uniqueEmail();
    const first = await as(owner).post('/v1/users', person({ phone, email })).expect(201);
    const other = await createGarageWithOwner(app);
    const otherOwner = (await staffLogin(app, other.ownerEmail, other.password)).cookie;
    const usedPhone = await as(otherOwner).post('/v1/users', person({ phone })).expect(409);
    expect(usedPhone.body.code).toBe('PHONE_ALREADY_USED');
    const usedEmail = await as(otherOwner).post('/v1/users', person({ email })).expect(409);
    expect(usedEmail.body.code).toBe('EMAIL_ALREADY_USED');
    const second = await as(owner)
      .post('/v1/users', person({ phone: randomPhone() }))
      .expect(201);
    const change = await as(owner).patch(`/v1/users/${second.body.id}`, { phone }).expect(409);
    expect(change.body.code).toBe('PHONE_ALREADY_USED');
    // A customer with the same number is another account.
    await as(owner).post('/v1/customers', { name: 'Also a customer', phone }).expect(201);
    expect(first.body.phone).toBe(phone);
  });

  it('the owner adds a phone to existing staff; the last way in cannot be removed', async () => {
    const email = uniqueEmail();
    const added = await as(owner).post('/v1/users', person({ email })).expect(201);
    const id = added.body.id;
    const phone = randomPhone();
    const both = await as(owner).patch(`/v1/users/${id}`, { phone }).expect(200);
    expect(both.body).toMatchObject({ email, phone, role: 'MANAGER' });
    await as(owner).patch(`/v1/users/${id}`, { email: '' }).expect(200);
    const none = await as(owner).patch(`/v1/users/${id}`, { phone: '' }).expect(400);
    expect(none.body.code).toBe('STAFF_CONTACT_REQUIRED');
    // Leaving them out changes neither.
    const renamed = await as(owner).patch(`/v1/users/${id}`, { name: 'New Name' }).expect(200);
    expect(renamed.body).toMatchObject({ name: 'New Name', phone, email: null });
  });

  it('Arabic staff get the message in Arabic', async () => {
    const added = await as(owner)
      .post('/v1/users', person({ phone: randomPhone(), locale: 'ar' }))
      .expect(201);
    expect(added.body.whatsapp.text).toContain('مرحباً Rami Staff');
  });

  describe('admin', () => {
    it('a super admin sends a garage owner’s link by WhatsApp; a plain admin may not', async () => {
      const su = (await signInAsNewAdmin(app, 'SUPER_ADMIN')).cookie;
      const plain = (await signInAsNewAdmin(app, 'ADMIN')).cookie;
      const mine = await createGarageWithOwner(app);
      const url = `/admin/v1/garages/${mine.garageId}/password-reset`;
      await as(plain).post(url, { sendBy: 'WHATSAPP' }).expect(403);
      const byEmail = await as(plain).post(url).expect(200);
      expect(byEmail.body).toMatchObject({ id: mine.garageId, whatsapp: null });

      const sent = await as(su).post(url, { sendBy: 'WHATSAPP' }).expect(200);
      // The garage's own number.
      expect(sent.body.whatsapp.phone).toBe('9610000000');
      await setPassword(linkIn(sent.body.whatsapp.text), 'owner password 24').expect(200);
      await staffLogin(app, mine.ownerEmail, 'owner password 24');
    });

    it('the Users page: finds staff by phone and sends their link by WhatsApp', async () => {
      const su = (await signInAsNewAdmin(app, 'SUPER_ADMIN')).cookie;
      const phone = randomPhone();
      const added = await as(owner).post('/v1/users', person({ phone })).expect(201);
      const list = await as(su)
        .get(`/admin/v1/users/staff?q=${phone.slice(-6)}`)
        .expect(200);
      expect(list.body.items).toEqual([
        expect.objectContaining({ id: added.body.id, phone, email: null }),
      ]);
      const link = await as(su).post(`/admin/v1/users/staff/${added.body.id}/link`).expect(200);
      expect(link.body).toMatchObject({ kind: 'invite', email: null });
      await setPassword(linkIn(link.body.whatsapp.text)).expect(200);
    });
  });
});
