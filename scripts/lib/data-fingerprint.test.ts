import { describe, expect, it } from 'vitest';
import { FINGERPRINT_SCOPES, fingerprintSql, isFingerprintScope } from './data-fingerprint';

describe('data fingerprint', () => {
  it('knows its scopes only', () => {
    expect(isFingerprintScope('schedule')).toBe(true);
    expect(isFingerprintScope('franchise-moves')).toBe(true);
    expect(isFingerprintScope('toString')).toBe(false);
    expect(isFingerprintScope('')).toBe(false);
  });

  it('hashes sorted rows without bookkeeping timestamps', () => {
    const q = fingerprintSql(FINGERPRINT_SCOPES.schedule[1]);
    expect(q).toContain("to_jsonb(t) - 'created_at' - 'updated_at' - 'fetched_at'");
    expect(q).toContain("string_agg(x, '|' ORDER BY x)");
    expect(q).toContain('FROM seasons t');
  });
});
