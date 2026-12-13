// Run against a throwaway Postgres only: FIXTURE_DATABASE_URL (never a real URL).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';

const url = process.env.FIXTURE_DATABASE_URL;
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

describe.skipIf(!url)('media store (fixture DB)', () => {
  let admin: postgres.Sql;

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    await admin.unsafe('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
    await admin.unsafe(read('Docs/DB_SCHEMA.sql'));
    process.env.DATABASE_URL = url;
  }, 60_000);
  afterAll(async () => { await admin?.end(); });

  it('loadRosterNames reads roster:LAC player names, [] when absent', async () => {
    const { loadRosterNames } = await import('./store');
    expect(await loadRosterNames(admin)).toEqual([]);
    await admin`INSERT INTO app_kv (key, value) VALUES ('roster:LAC', ${admin.json({ team: 'LAC', players: [{ name: 'Brook Lopez' }, { name: 'Kris Dunn' }, { nope: 1 }] })})`;
    expect(await loadRosterNames(admin)).toEqual(['Brook Lopez', 'Kris Dunn']);
  });
});
