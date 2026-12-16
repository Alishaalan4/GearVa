import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { withoutRenderSettings } from '../src/scripts/restore-filter';

/** Through the filter in pieces of `size` bytes, so lines are cut anywhere. */
async function filter(sql: string, size: number): Promise<string> {
  const bytes = Buffer.from(sql, 'utf8');
  const pieces: Buffer[] = [];
  for (let i = 0; i < bytes.length; i += size) pieces.push(bytes.subarray(i, i + size));
  const out: Buffer[] = [];
  for await (const c of Readable.from(pieces).pipe(withoutRenderSettings())) out.push(c as Buffer);
  return Buffer.concat(out).toString('utf8');
}

const RENDER = 'ALTER TABLE ONLY public.owners ALTER COLUMN id SET (pg_attver=31146624);';
const ROWS = `COPY public.owners (id, name) FROM stdin;
1\tجهاد عبدالله
2\t${RENDER}
${RENDER}
\\.
`;

describe('withoutRenderSettings (backup and restore, step 7.20)', () => {
  it.each([1, 7, 64, 100_000])(
    'takes out only the setting, in pieces of %i bytes',
    async (size) => {
      const sql = `CREATE TABLE public.owners (\n    id integer\n);\n${RENDER}\n${RENDER}\n\nALTER TABLE ONLY public.owners FORCE ROW LEVEL SECURITY;\n${ROWS}${RENDER}\nSELECT 1;`;
      expect(await filter(sql, size)).toBe(
        `CREATE TABLE public.owners (\n    id integer\n);\n\nALTER TABLE ONLY public.owners FORCE ROW LEVEL SECURITY;\n${ROWS}SELECT 1;`,
      );
    },
  );

  it('leaves out the schema every database has, and keeps its permissions', async () => {
    const grant = 'GRANT USAGE ON SCHEMA public TO gearva_app;\n';
    expect(await filter(`CREATE SCHEMA public;\n${grant}`, 10)).toBe(grant);
  });

  it('keeps another setting of the same column', async () => {
    const line = (s: string) => `ALTER TABLE ONLY public.a ALTER COLUMN b SET (${s});\n`;
    expect(await filter(line('n_distinct=5, pg_attver=1'), 10)).toBe(line('n_distinct=5'));
    expect(await filter(line('n_distinct=5'), 10)).toBe(line('n_distinct=5'));
  });
});
