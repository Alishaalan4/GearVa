// npm run owner:email -w @gearva/database -- <current email> <new email> [--yes]
//
// Changes the login email of an owner app account (the app and the garages cannot: the
// email is fixed once the password is set, so nobody can take over an account). Without
// --yes it only shows what it would change. With --yes, in one transaction:
//   - owners.email becomes the new email (the password stays; any unused invite or reset
//     link is cancelled),
//   - each garage's contact email for this person that was the old email becomes the new
//     one (garage_customers.email), so the garage still invites and reminds the same inbox,
//   - the owner is signed out on every phone (their sessions are revoked),
//   - an audit row "owner.email_changed" (actor SYSTEM) records old and new.
//
// Runs with PLATFORM_DATABASE_URL: from .env locally, or set in the shell for the live
// database (the value from gearva-api's Environment on Render; Render's internal host
// "dpg-…-a" is turned into the external Frankfurt one, with SSL).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createPrismaClient } from '../client';

const USAGE =
  'Usage: npm run owner:email -w @gearva/database -- <current email> <new email> [--yes]';
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function databaseUrl(): string {
  if (!process.env.PLATFORM_DATABASE_URL) {
    const envFile = join(__dirname, '../../../../.env');
    if (existsSync(envFile)) process.loadEnvFile(envFile);
  }
  const raw = process.env.PLATFORM_DATABASE_URL;
  if (!raw) throw new Error('PLATFORM_DATABASE_URL is not set');
  const url = new URL(raw);
  if (/^dpg-[a-z0-9]+-a$/.test(url.hostname)) {
    url.hostname = `${url.hostname}.frankfurt-postgres.render.com`;
  }
  if (url.hostname.endsWith('.render.com') && !url.searchParams.has('sslmode')) {
    url.searchParams.set('sslmode', 'require');
  }
  return url.toString();
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [from, to] = args.filter((a) => !a.startsWith('--')).map((a) => a.trim().toLowerCase());
  const confirmed = args.includes('--yes');
  if (!from || !to) throw new Error(USAGE);
  if (!EMAIL.test(to)) throw new Error(`"${to}" is not a valid email`);
  if (from === to) throw new Error('The two emails are the same');

  const db = createPrismaClient(databaseUrl());
  try {
    const owner = await db.owner.findUnique({ where: { email: from } });
    if (!owner) throw new Error(`No owner app account with the email ${from}`);
    if (await db.owner.findUnique({ where: { email: to } })) {
      throw new Error(`${to} is already the login of another owner app account`);
    }
    const contacts = await db.garageCustomer.findMany({
      where: { ownerId: owner.id, email: { equals: from, mode: 'insensitive' } },
      select: { id: true, garage: { select: { name: true } } },
    });
    const sessions = await db.session.count({
      where: { subjectType: 'OWNER', subjectId: owner.id, revokedAt: null },
    });

    console.log(`Owner: ${owner.name} (${owner.phone})`);
    console.log(`Login email: ${from} -> ${to}`);
    console.log(
      `Garage contact emails to change: ${contacts.length}` +
        (contacts.length ? ` (${contacts.map((c) => c.garage.name).join(', ')})` : ''),
    );
    console.log(`Signed-in sessions to end: ${sessions}`);
    if (!confirmed) {
      console.log('\nNothing changed. Run it again with --yes at the end to make the change.');
      return;
    }

    await db.$transaction(async (tx) => {
      const now = new Date();
      await tx.owner.update({
        where: { id: owner.id },
        data: { email: to, inviteTokenHash: null, inviteExpiresAt: null },
      });
      await tx.garageCustomer.updateMany({
        where: { id: { in: contacts.map((c) => c.id) } },
        data: { email: to },
      });
      // A branch's own file of the same person (step 7.18).
      await tx.customerBranch.updateMany({
        where: {
          customer: { ownerId: owner.id },
          email: { equals: from, mode: 'insensitive' },
        },
        data: { email: to },
      });
      await tx.session.updateMany({
        where: { subjectType: 'OWNER', subjectId: owner.id, revokedAt: null },
        data: { revokedAt: now },
      });
      await tx.auditLog.create({
        data: {
          actorType: 'SYSTEM',
          action: 'owner.email_changed',
          entityType: 'owner',
          entityId: owner.id,
          before: { email: from },
          after: { email: to },
        },
      });
    });
    console.log(`\nDone. Sign in to the app with ${to} and the same password.`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
