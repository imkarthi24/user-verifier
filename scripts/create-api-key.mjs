// Creates an API key for a requester:  npm run key:create -- TPSWEB
// The key is printed once. Only its SHA-256 hash is stored, so it can't be shown again.
// Uses DATABASE_URL from the environment, or from .env when it isn't set there.
import console from 'node:console';
import { createHash, randomBytes } from 'node:crypto';
import process from 'node:process';
import mysql from 'mysql2/promise';
import { connectionSecurity } from '../src/server/db/connection-security.ts';

const code = process.argv[2];
if (!code) {
  console.error('Usage: npm run key:create -- <REQUESTER_CODE>');
  process.exit(1);
}
if (!process.env.DATABASE_URL) process.loadEnvFile();

const key = randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(key).digest('hex'); // same as ApiKeyAuthenticator

const uri = process.env.DATABASE_URL;
const conn = await mysql.createConnection({ uri, ...connectionSecurity(uri) });
try {
  const [result] = await conn.execute(
    'INSERT INTO requester_api_keys (requester_id, key_prefix, key_hash) SELECT id, ?, ? FROM requesters WHERE code = ?',
    [key.slice(0, 8), hash, code],
  );
  if (result.affectedRows === 0) {
    console.error(`No requester with code "${code}"`);
    process.exitCode = 1;
  } else {
    console.error(`API key for ${code} on ${conn.config.host}/${conn.config.database}. Copy it now, it is not stored:`);
    console.log(key); // the only line on stdout, so it can be piped
  }
} finally {
  await conn.end();
}
