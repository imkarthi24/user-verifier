import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RowDataPacket } from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiKeyAuthenticator } from '@/server/application/api-key-authenticator';
import { getPool } from '@/server/db/pool';
import { silentLogger } from '@/server/logging/logger';
import { ConfigRepository } from '@/server/repositories/config-repository';
import { systemClock } from '@/server/shared/clock';
import { TtlCache } from '@/server/shared/ttl-cache';

/** The script runs in its own process, so its rows are committed; they are removed before and after. */
describe('scripts/create-api-key.mjs', () => {
  const CODE = 'IT_KEYSCRIPT';
  const run = (...args: string[]) => promisify(execFile)(process.execPath, ['scripts/create-api-key.mjs', ...args]);

  async function cleanUp(): Promise<void> {
    await getPool().query('DELETE k FROM requester_api_keys k JOIN requesters r ON r.id = k.requester_id WHERE r.code = ?', [CODE]);
    await getPool().query('DELETE FROM requesters WHERE code = ?', [CODE]);
  }

  beforeAll(async () => {
    await cleanUp();
    await getPool().query("INSERT INTO requesters (code, name, flow) VALUES (?, 'x', 'SURVEY')", [CODE]);
  });
  afterAll(async () => {
    await cleanUp();
    await getPool().end();
  });

  it('creates a key that ApiKeyAuthenticator accepts, and stores only its prefix and hash', async () => {
    const key = (await run(CODE)).stdout.trim();
    expect(key).toMatch(/^[\w-]{43}$/);

    const repo = new ConfigRepository(getPool());
    const auth = new ApiKeyAuthenticator({ repo, cache: new TtlCache(60_000, systemClock), clock: systemClock, log: silentLogger });
    expect(await auth.authenticate(`Bearer ${key}`)).toMatchObject({ code: CODE });

    const [rows] = await getPool().query<RowDataPacket[]>('SELECT * FROM requester_api_keys WHERE key_prefix = ?', [key.slice(0, 8)]);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(key);
  });

  it('fails for an unknown requester or no argument', async () => {
    await expect(run('IT_NOPE')).rejects.toMatchObject({ code: 1, stdout: '' });
    await expect(run()).rejects.toMatchObject({ code: 1 });
  });
});
