// npm run restore -w @gearva/database -- <file.dump>
//
// Puts a backup (backup-db.ts) into a NEW, empty database, after `bootstrap:render` made
// its roles (docs/deploy.md). Asks for that database's MIGRATION_DATABASE_URL, so the
// tables belong to gearva_migrator as always. Refuses a database that has any table, so it
// can never write over data. Then marks the migrations as applied, so the API starts
// normally and later migrations still run.
import { readFileSync } from 'node:fs';
import { createPrismaClient } from '../client';
import {
  type BackupInfo,
  MIGRATIONS_TABLE,
  migrationNames,
  prismaCli,
  restore,
  runSql,
} from './backup-tools';
import { askSecret, loadEnv, toExternalUrl } from './live-database';

async function main(): Promise<void> {
  const file = process.argv[2];
  if (!file?.endsWith('.dump')) {
    throw new Error('Usage: npm run restore -w @gearva/database -- <file.dump>');
  }
  const info = JSON.parse(readFileSync(file.replace(/\.dump$/, '.json'), 'utf8')) as BackupInfo;
  const known = migrationNames();
  const missing = info.migrations.filter((m) => !known.includes(m));
  if (missing.length > 0)
    throw new Error(`This code is older than the backup: ${missing.join(', ')}`);

  let url: URL;
  if (process.env.RESTORE_DATABASE_URL) {
    url = toExternalUrl(process.env.RESTORE_DATABASE_URL);
  } else {
    url = toExternalUrl(
      await askSecret('Paste MIGRATION_DATABASE_URL of the NEW database (hidden), then Enter: '),
    );
  }
  if (decodeURIComponent(url.username) !== 'gearva_migrator') {
    throw new Error('That is not MIGRATION_DATABASE_URL (its user is gearva_migrator)');
  }
  loadEnv('MIGRATION_DATABASE_URL');

  const db = createPrismaClient(url.toString());
  try {
    const [row] = await db.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'public'`,
    );
    if (Number(row!.n) > 0) {
      throw new Error('That database already has tables. A backup goes only into an empty one');
    }
  } finally {
    await db.$disconnect();
  }

  console.log(`Restoring the backup of ${info.takenAt}...`);
  await restore(url, file);
  for (const name of info.migrations) {
    if (prismaCli(['migrate', 'resolve', '--applied', name], url) !== 0) {
      throw new Error(`The data is in, but migration ${name} could not be marked as applied`);
    }
  }
  // As the migration of step 7.24 does, so the next backup can read the list.
  const open = `GRANT SELECT ON "${MIGRATIONS_TABLE}" TO gearva_platform;`;
  await runSql(url, [Buffer.from(open)], 'Opening the list of migrations');
  console.log(
    `Done: ${Object.keys(info.rows).length} tables restored. The API can start on it now.`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
