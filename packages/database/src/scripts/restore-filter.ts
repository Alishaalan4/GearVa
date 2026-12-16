import { Transform } from 'node:stream';

/** A new database already has the public schema; its permissions are still restored. */
const EVERY_DATABASE_HAS = /^(CREATE SCHEMA public;|COMMENT ON SCHEMA public IS .*;)$/;

/**
 * Render's Postgres adds its own setting, pg_attver, to every column. It is not ours and no
 * other Postgres knows it, so it is taken out of the SQL on the way into a database. Rows
 * (between COPY ... FROM stdin and \.) always pass untouched, whatever they contain.
 *
 * Works on latin1 lines, so every byte of the rows comes out as it went in.
 */
export function withoutRenderSettings(): Transform {
  let rest = '';
  let inRows = false;

  const clean = (line: string): string => {
    const text = line.replace(/\r?\n$/, '');
    if (inRows) {
      if (text === '\\.') inRows = false;
      return line;
    }
    if (/^COPY .+ FROM stdin;$/.test(text)) {
      inRows = true;
      return line;
    }
    if (EVERY_DATABASE_HAS.test(text)) return '';
    const setting = /^(ALTER TABLE ONLY .+ ALTER COLUMN .+ SET )\((.*\bpg_attver=.*)\);$/.exec(
      text,
    );
    if (!setting) return line;
    const others = setting[2]!.split(/,\s*/).filter((s) => !/^pg_attver=/.test(s));
    return others.length > 0 ? `${setting[1]}(${others.join(', ')});\n` : '';
  };

  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const lines = (rest + chunk.toString('latin1')).split(/(?<=\n)/);
      rest = lines.at(-1)?.endsWith('\n') ? '' : (lines.pop() ?? '');
      done(null, Buffer.from(lines.map(clean).join(''), 'latin1'));
    },
    flush(done) {
      done(null, Buffer.from(rest ? clean(rest) : '', 'latin1'));
    },
  });
}
