import mysql from 'mysql2/promise';
import { getEnv } from '../config/env';
import { connectionSecurity } from './connection-security';

/**
 * One mysql2 pool for the whole process. Plain SQL, no ORM.
 *   1. Always use ? placeholders. Never build SQL by concatenating strings.
 *   2. SQL only lives in src/server/repositories/.
 *   3. Work that must share a connection goes through withTransaction().
 */

const g = globalThis as unknown as { __vsPool?: mysql.Pool };

export function getPool(): mysql.Pool {
  // globalThis keeps one pool across Next.js dev hot reloads.
  g.__vsPool ??= mysql.createPool({
    uri: getEnv().DATABASE_URL,
    ...connectionSecurity(getEnv().DATABASE_URL),
    connectionLimit: 10,
    timezone: 'Z', // all DATETIMEs are UTC
    supportBigNumbers: true,
    bigNumberStrings: true, // BIGINT ids → strings (JSON-safe; numbers lose precision past 2^53)
    decimalNumbers: true, // DECIMAL(5,2) scores → numbers
    typeCast(field, next) {
      // BOOLEAN is TINYINT(1) in MySQL: return true/false instead of 1/0.
      if (field.type === 'TINY' && field.length === 1) {
        const v = field.string();
        return v === null ? null : v === '1';
      }
      return next();
    },
  });
  return g.__vsPool;
}

/** Runs fn on ONE connection inside a transaction: commits, or rolls back and rethrows. */
export async function withTransaction<T>(
  pool: Pick<mysql.Pool, 'getConnection'>,
  fn: (conn: mysql.PoolConnection) => Promise<T>,
): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    // A connection that can't roll back is broken: drop it, and report the original error.
    await conn.rollback().catch(() => conn.destroy());
    throw err;
  } finally {
    conn.release();
  }
}
