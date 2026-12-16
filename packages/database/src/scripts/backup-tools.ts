// Shared by backup-db.ts and restore-db.ts: pg_dump and pg_restore from the Postgres image
// the local database already uses, and the row count of every table.
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { PrismaClient } from '../generated/prisma/client';
import { withoutRenderSettings } from './restore-filter';

const IMAGE = 'postgres:17-alpine';
export const packageRoot = join(__dirname, '../..');
/** The only table the platform role may not read; restoring writes it again. */
export const MIGRATIONS_TABLE = '_prisma_migrations';

/** What is written beside a backup file. */
export interface BackupInfo {
  takenAt: string;
  database: string;
  /** the migrations its tables come from, oldest first */
  migrations: string[];
  rows: Record<string, number>;
}

export function migrationNames(): string[] {
  return readdirSync(join(packageRoot, 'prisma/migrations'), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

/** Connection arguments; the password goes through the environment, never the command. */
function connection(url: URL): { args: string[]; env: NodeJS.ProcessEnv } {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return {
    args: [
      '-h',
      local ? 'host.docker.internal' : url.hostname,
      '-p',
      url.port || '5432',
      '-U',
      decodeURIComponent(url.username),
      '-d',
      decodeURIComponent(url.pathname.slice(1)),
    ],
    env: {
      ...process.env,
      PGPASSWORD: decodeURIComponent(url.password),
      // Render's certificate is checked by our own client; this image has no CA list.
      PGSSLMODE: url.searchParams.has('sslmode') ? 'require' : 'prefer',
    },
  };
}

const docker = (tool: string) => [
  'run',
  '--rm',
  '-i',
  '-e',
  'PGPASSWORD',
  '-e',
  'PGSSLMODE',
  IMAGE,
  tool,
];

function finished(child: ReturnType<typeof spawn>, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    child.on('error', () => reject(new Error('Docker is not running. Start Docker Desktop first')));
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${what} failed (see above)`)),
    );
  });
}

export async function dump(url: URL, snapshot: string, file: string): Promise<void> {
  const { args, env } = connection(url);
  const child = spawn(
    'docker',
    [
      ...docker('pg_dump'),
      ...args,
      '--format=custom',
      '--no-owner',
      // Only our own tables and functions, nothing the host added beside them.
      '--schema=public',
      // The platform role sees every row through its policies; without this pg_dump stops.
      '--enable-row-security',
      `--snapshot=${snapshot}`,
      `--exclude-table=public.${MIGRATIONS_TABLE}`,
    ],
    { env, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const done = finished(child, 'pg_dump');
  await Promise.all([pipeline(child.stdout!, createWriteStream(file, { mode: 0o600 })), done]);
}

/** Into an empty database, as the role that will own the tables (gearva_migrator). */
export async function restore(url: URL, file: string): Promise<void> {
  const { env } = connection(url);
  // The whole file is read before the first write, so a damaged one changes nothing.
  const read = spawn('docker', [...docker('pg_restore'), '--no-owner', '-f', '-'], {
    env,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const sql: Buffer[] = [];
  const reading = Promise.allSettled([
    pipeline(createReadStream(file), read.stdin!),
    pipeline(read.stdout!, withoutRenderSettings(), async (chunks: AsyncIterable<Buffer>) => {
      for await (const chunk of chunks) sql.push(chunk);
    }),
  ]);
  await finished(read, 'Reading the backup');
  for (const result of await reading) if (result.status === 'rejected') throw result.reason;

  await runSql(url, sql, 'Restoring');
}

/** Everything or nothing, as the role in the URL. */
export async function runSql(url: URL, sql: Buffer[], what: string): Promise<void> {
  const { args, env } = connection(url);
  const child = spawn(
    'docker',
    [
      ...docker('psql'),
      ...args,
      ...['--no-psqlrc', '--quiet', '--single-transaction', '-v', 'ON_ERROR_STOP=1'],
      ...['-o', '/dev/null'],
    ],
    { env, stdio: ['pipe', 'inherit', 'inherit'] },
  );
  // psql's own message says more than the broken pipe it leaves behind.
  const writing = Promise.allSettled([pipeline(Readable.from(sql), child.stdin!)]);
  await finished(child, what);
  for (const result of await writing) if (result.status === 'rejected') throw result.reason;
}

export function migrationSql(name: string): Buffer {
  return readFileSync(join(packageRoot, 'prisma/migrations', name, 'migration.sql'));
}

/**
 * The migrations a database has, or null before step 7.24, which lets the platform role
 * read Prisma's list.
 */
export async function appliedMigrations(db: Reader): Promise<string[] | null> {
  const [row] = await db.$queryRawUnsafe<{ readable: boolean | null }[]>(
    `SELECT has_table_privilege(to_regclass('public.${MIGRATIONS_TABLE}'), 'SELECT') AS readable`,
  );
  if (!row?.readable) return null;
  const rows = await db.$queryRawUnsafe<{ name: string }[]>(
    `SELECT migration_name AS name FROM "${MIGRATIONS_TABLE}"
     WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1`,
  );
  return rows.map((r) => r.name);
}

export function prismaCli(args: string[], url: URL, quiet = true): number {
  const cli = join(dirname(require.resolve('prisma/package.json')), 'build/index.js');
  return (
    spawnSync(process.execPath, [cli, ...args], {
      cwd: packageRoot,
      stdio: quiet ? 'ignore' : 'inherit',
      env: { ...process.env, MIGRATION_DATABASE_URL: url.toString() },
    }).status ?? 1
  );
}

type Reader = Pick<PrismaClient, '$queryRawUnsafe'>;

export async function countRows(db: Reader): Promise<Record<string, number>> {
  const tables = await db.$queryRawUnsafe<{ name: string }[]>(
    `SELECT tablename AS name FROM pg_tables
     WHERE schemaname = 'public' AND tablename <> '${MIGRATIONS_TABLE}' ORDER BY 1`,
  );
  const rows: Record<string, number> = {};
  for (const { name } of tables) {
    const [row] = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${name}"`);
    rows[name] = Number(row!.n);
  }
  return rows;
}

/**
 * Row security hides rows silently, from the copy and from the count alike, so every table
 * with it must let this role read everything.
 */
export async function assertReadsEverything(db: Reader): Promise<void> {
  const hidden = await db.$queryRawUnsafe<{ name: string }[]>(
    `SELECT c.relname AS name FROM pg_class c
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relrowsecurity
       AND NOT (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = current_user)
       AND NOT EXISTS (
         SELECT 1 FROM pg_policies p
         WHERE p.schemaname = 'public' AND p.tablename = c.relname
           AND p.permissive = 'PERMISSIVE' AND p.cmd IN ('ALL', 'SELECT')
           AND current_user = ANY(p.roles) AND p.qual = 'true')`,
  );
  if (hidden.length > 0) {
    throw new Error(`Rows could be missing from: ${hidden.map((t) => t.name).join(', ')}`);
  }
}

/** Throws with the tables that differ. */
export function assertSameRows(
  expected: Record<string, number>,
  actual: Record<string, number>,
): void {
  const names = [...new Set([...Object.keys(expected), ...Object.keys(actual)])];
  const wrong = names.filter((n) => expected[n] !== actual[n]);
  if (wrong.length > 0) {
    throw new Error(
      `The copy is not complete: ${wrong
        .map((n) => `${n} has ${actual[n] ?? 'no table'}, expected ${expected[n] ?? 'no table'}`)
        .join('; ')}`,
    );
  }
}
