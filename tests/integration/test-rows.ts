import type { ResultSetHeader } from 'mysql2/promise';
import { getPool } from '@/server/db/pool';

/**
 * Committed rows, for tests that need several connections and so can't run in one rolled-back transaction.
 * Every code starts with IT_VR / it_vr, and cleanUp() removes exactly those rows.
 */
export async function insertRow(table: string, row: Record<string, unknown>): Promise<number> {
  const [result] = await getPool().query<ResultSetHeader>('INSERT INTO ?? SET ?', [table, row]);
  return result.insertId;
}

export const insertRequester = (code: string) => insertRow('requesters', { code, name: 'x', flow: 'SURVEY' });
export const insertProvider = (code: string) => insertRow('providers', { code, name: 'x' });

export async function cleanUp(): Promise<void> {
  const requests = "SELECT v.id FROM verification_requests v JOIN requesters r ON r.id = v.requester_id WHERE r.code LIKE 'IT\\_VR%'";
  const providers = "SELECT id FROM providers WHERE code LIKE 'it\\_vr%'";
  for (const sql of [
    `DELETE FROM provider_results WHERE request_id IN (${requests})`, // raw responses go with them
    `DELETE v FROM verification_requests v JOIN requesters r ON r.id = v.requester_id WHERE r.code LIKE 'IT\\_VR%'`,
    `DELETE c FROM rate_limit_counters c JOIN provider_rate_limits l ON l.id = c.provider_rate_limit_id WHERE l.provider_id IN (${providers})`,
    `DELETE FROM provider_rate_limits WHERE provider_id IN (${providers})`,
    "DELETE p FROM policies p JOIN requesters r ON r.id = p.requester_id WHERE r.code LIKE 'IT\\_VR%'",
    "DELETE k FROM requester_api_keys k JOIN requesters r ON r.id = k.requester_id WHERE r.code LIKE 'IT\\_VR%'",
    "DELETE FROM providers WHERE code LIKE 'it\\_vr%'",
    "DELETE FROM requesters WHERE code LIKE 'IT\\_VR%'",
  ]) {
    await getPool().query(sql);
  }
}
