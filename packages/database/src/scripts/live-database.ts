import { existsSync } from 'node:fs';
import { join } from 'node:path';

const envFile = join(__dirname, '../../../../.env');

/** Reads .env unless the variable is already set in the shell. */
export function loadEnv(name: string): void {
  if (!process.env[name] && existsSync(envFile)) process.loadEnvFile(envFile);
}

/**
 * The URL as reachable from a computer: Render's internal host "dpg-…-a" (what its
 * Environment page shows) becomes the external Frankfurt one, with SSL.
 */
export function toExternalUrl(raw: string): URL {
  const url = new URL(raw.trim().replace(/^["']|["']$/g, ''));
  if (/^dpg-[a-z0-9]+-a$/.test(url.hostname)) {
    url.hostname = `${url.hostname}.frankfurt-postgres.render.com`;
  }
  if (url.hostname.endsWith('.render.com')) {
    url.searchParams.set('sslmode', 'verify-full');
  }
  return url;
}

/** Asks for a secret without showing it, so it stays out of the screen and the history. */
export function askSecret(question: string): Promise<string> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) throw new Error('Run this in a terminal: it asks for the database URL');
  stdout.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const stop = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stdout.write('\n');
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          stop();
          resolve(value.trim());
          return;
        }
        if (char === '\u0003') {
          stop();
          reject(new Error('Stopped'));
          return;
        }
        value = char === '\u007f' || char === '\b' ? value.slice(0, -1) : value + char;
      }
    };
    stdin.on('data', onData);
  });
}
