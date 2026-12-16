// npm run backup -w @gearva/database            the live database (asks for its URL)
// npm run backup -w @gearva/database -- --local  the local one, to try it
//
// Copies the whole database to Desktop/Gearva-backups and proves the copy: it is restored
// into a temporary local database, every table's rows are counted and compared with the
// original, and the tables are compared with the schema. A backup that fails is deleted.
// Only reads the live database. Needs Docker and the local database (`npm run db:up`).
//
// The URL is gearva-api's PLATFORM_DATABASE_URL on Render. The platform role may read every
// row of every table except Prisma's migration list, which restoring writes again.
import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createPrismaClient } from '../client';
import {
  type BackupInfo,
  assertReadsEverything,
  assertSameRows,
  countRows,
  dump,
  migrationNames,
  prismaCli,
  restore,
} from './backup-tools';
import { askSecret, loadEnv, toExternalUrl } from './live-database';

const CHECK_DATABASE = 'gearva_backup_check';

async function sourceUrl(): Promise<URL> {
  if (process.argv.includes('--local')) return new URL(process.env.PLATFORM_DATABASE_URL!);
  const url = toExternalUrl(
    await askSecret('Paste PLATFORM_DATABASE_URL from Render (it stays hidden), then Enter: '),
  );
  if (decodeURIComponent(url.username) !== 'gearva_platform') {
    throw new Error('That is not PLATFORM_DATABASE_URL (its user is gearva_platform)');
  }
  return url;
}

/** The dump and the counts come from the same moment, even while garages are working. */
async function copy(url: URL, file: string): Promise<Record<string, number>> {
  const db = createPrismaClient(url.toString());
  try {
    return await db.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRawUnsafe<{ id: string }[]>(
          'SELECT pg_export_snapshot() AS id',
        );
        await assertReadsEverything(tx);
        const rows = await countRows(tx);
        await dump(url, row!.id, file);
        return rows;
      },
      { isolationLevel: 'RepeatableRead', timeout: 30 * 60_000, maxWait: 60_000 },
    );
  } finally {
    await db.$disconnect();
  }
}

async function check(file: string, rows: Record<string, number>): Promise<void> {
  const url = new URL(process.env.MIGRATION_DATABASE_URL!);
  const platform = new URL(process.env.PLATFORM_DATABASE_URL!);
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Error('The check restores into the local database, but .env points elsewhere');
  }
  const server = createPrismaClient(url.toString());
  url.pathname = platform.pathname = `/${CHECK_DATABASE}`;
  try {
    await server.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${CHECK_DATABASE}"`);
    await server.$executeRawUnsafe(`CREATE DATABASE "${CHECK_DATABASE}"`);
    await restore(url, file);
    const db = createPrismaClient(platform.toString());
    try {
      assertSameRows(rows, await countRows(db));
    } finally {
      await db.$disconnect();
    }
    const differs = prismaCli(
      [
        'migrate',
        'diff',
        '--from-config-datasource',
        '--to-schema',
        'prisma/schema.prisma',
        '--exit-code',
      ],
      url,
    );
    if (differs !== 0) {
      throw new Error(
        'The database is not at the same version as this code. Push, wait until gearva-api is Live, and try again',
      );
    }
  } finally {
    await server.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${CHECK_DATABASE}"`);
    await server.$disconnect();
  }
}

async function main(): Promise<void> {
  loadEnv('MIGRATION_DATABASE_URL');
  const url = await sourceUrl();
  const now = new Date();
  const stamp = now.toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '');
  const folder = join(homedir(), 'Desktop', 'Gearva-backups');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `gearva-${stamp}.dump`);
  // Only a copy that passed the check gets the name of a backup.
  const unchecked = `${file}.unchecked`;

  try {
    console.log('Copying the database...');
    const rows = await copy(url, unchecked);
    console.log('Checking the copy: restoring it on this computer and counting...');
    await check(unchecked, rows);
    renameSync(unchecked, file);
    const info: BackupInfo = {
      takenAt: now.toISOString(),
      database: url.hostname,
      migrations: migrationNames(),
      rows,
    };
    writeFileSync(file.replace(/\.dump$/, '.json'), `${JSON.stringify(info, null, 2)}\n`);
    const total = Object.values(rows).reduce((a, b) => a + b, 0);
    console.log(
      `\nBackup OK: ${Object.keys(rows).length} tables, ${total} rows, ${Math.ceil(statSync(file).size / 1024)} KB.\n` +
        `  garages ${rows.garages}, customers ${rows.garage_customers}, cars ${rows.vehicles}, ` +
        `visits ${rows.visits}, invoices ${rows.invoices}\n  ${file}\n` +
        'It holds personal data: keep it private, and keep the .json file beside it.',
    );
  } catch (error) {
    rmSync(unchecked, { force: true });
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error(`\nNo backup was made. ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
