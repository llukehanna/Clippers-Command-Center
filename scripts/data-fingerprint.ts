// Prints a hash of one scope's data (lib/data-fingerprint.ts).
// Usage: npm run --silent data-fingerprint -- <schedule|franchise-moves>
import { createHash } from 'node:crypto';
import { sql } from './lib/db.js';
import { FINGERPRINT_SCOPES, fingerprintSql, isFingerprintScope } from './lib/data-fingerprint.js';

async function main() {
  const scope = process.argv[2] ?? '';
  if (!isFingerprintScope(scope)) throw new Error(`unknown scope "${scope}" (${Object.keys(FINGERPRINT_SCOPES).join(', ')})`);
  const parts: string[] = [];
  for (const source of FINGERPRINT_SCOPES[scope]) {
    const [row] = await sql.unsafe<{ h: string }[]>(fingerprintSql(source));
    parts.push(row.h);
  }
  console.log(createHash('md5').update(parts.join(',')).digest('hex'));
  await sql.end();
}

main().catch(async (err) => {
  console.error('[data-fingerprint] Failed:', err);
  await sql.end({ timeout: 5 }).catch(() => {});
  process.exit(1);
});
