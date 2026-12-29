import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { withTransaction } from '../db/pool';
import type {
  ClaimedVerification,
  ClientInfo,
  CompletedVerification,
  NewVerification,
  ProviderDecision,
  ProviderSummary,
  VerificationRecord,
} from '../domain/types';

/** What provider_results.details holds: read for a single case, not searched. */
interface ResultDetails {
  policyVersion: number;
  reasons: string[];
  checks: ProviderDecision['checks'];
  flags: string[];
  httpStatus?: number;
  attemptCount: number;
  errorMessage?: string;
}

/**
 * Writes and reads verifications. Spec: docs/DB-SCHEMA.md §3.D.
 * A row goes PENDING (create) → PROCESSING (claim, once only) → COMPLETED (complete).
 */
export class VerificationRepository {
  constructor(private readonly pool: Pool) {}

  async create({ publicId, requesterId, input, createdAt, expiresAt }: NewVerification): Promise<void> {
    const { market, ...rest } = input; // market has its own column
    await this.pool.execute(
      `INSERT INTO verification_requests (public_id, requester_id, market, input, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [publicId, requesterId, market, toJson(rest), createdAt, expiresAt],
    );
  }

  /** Succeeds once per verification, also when requests arrive in parallel. */
  async claim(
    publicId: string,
    client: ClientInfo,
    now: Date,
  ): Promise<ClaimedVerification | 'NOT_FOUND' | 'EXPIRED' | 'ALREADY_USED'> {
    const [update] = await this.pool.execute<ResultSetHeader>(
      `UPDATE verification_requests SET status = 'PROCESSING', client = ?
        WHERE public_id = ? AND status = 'PENDING' AND expires_at > ?`,
      [toJson(client), publicId, now],
    );
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT v.id, v.status, v.market, v.input, r.id AS requester_id, r.code, r.flow, r.allowed_origins
         FROM verification_requests v
         JOIN requesters r ON r.id = v.requester_id
        WHERE v.public_id = ?`,
      [publicId],
    );
    const row = rows[0];
    if (!row) return 'NOT_FOUND';
    if (update.affectedRows === 0) return row.status === 'PENDING' ? 'EXPIRED' : 'ALREADY_USED';
    return {
      id: String(row.id),
      requester: { id: row.requester_id, code: row.code, flow: row.flow, allowedOrigins: row.allowed_origins ?? [] },
      input: { ...row.input, market: row.market },
    };
  }

  /** Saves the decision, every provider's result and the raw responses, or nothing. */
  async complete(id: string, { outcome, policySnapshot, latencyMs, completedAt }: CompletedVerification): Promise<void> {
    await withTransaction(this.pool, async (conn) => {
      const [update] = await conn.execute<ResultSetHeader>(
        `UPDATE verification_requests
            SET status = 'COMPLETED', decision = ?, reasons = ?, resolved_country = ?, policy_snapshot = ?,
                latency_ms = ?, completed_at = ?
          WHERE id = ? AND status = 'PROCESSING'`,
        [
          outcome.decision,
          toJson(outcome.reasons),
          outcome.resolvedCountry ?? null,
          toJson(policySnapshot),
          latencyMs,
          completedAt,
          id,
        ],
      );
      if (update.affectedRows !== 1) throw new Error('The verification is not in PROCESSING');
      for (const provider of outcome.providers) await insertResult(conn, id, provider, completedAt);
    });
  }

  /** Scoped to the requester: a caller can only read its own results. */
  async findByPublicId(publicId: string, requesterId: number, now: Date): Promise<VerificationRecord | null> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT id, public_id, status, expires_at, decision, reasons, resolved_country, created_at, completed_at
         FROM verification_requests
        WHERE public_id = ? AND requester_id = ?`,
      [publicId, requesterId],
    );
    const row = rows[0];
    if (!row) return null;

    const record: VerificationRecord = {
      verificationId: row.public_id,
      status: row.status === 'PENDING' && row.expires_at <= now ? 'EXPIRED' : row.status,
      createdAt: row.created_at.toISOString(),
      completedAt: row.completed_at?.toISOString() ?? null,
    };
    if (row.status !== 'COMPLETED') return record;
    return {
      ...record,
      decision: row.decision,
      reasons: row.reasons,
      country: row.resolved_country,
      providers: await this.providerSummaries(row.id),
    };
  }

  private async providerSummaries(requestId: string): Promise<ProviderSummary[]> {
    const [rows] = await this.pool.execute<RowDataPacket[]>(
      `SELECT p.code, pr.mode, pr.status, pr.skip_reason, pr.decision, pr.score, pr.country, pr.details
         FROM provider_results pr
         JOIN providers p ON p.id = pr.provider_id
        WHERE pr.request_id = ?
        ORDER BY pr.id`,
      [requestId],
    );
    return rows.map((row) => {
      const details = row.details as ResultDetails;
      return {
        provider: row.code,
        mode: row.mode,
        policyVersion: details.policyVersion,
        status: row.status,
        skipReason: row.skip_reason,
        decision: row.decision,
        score: row.score,
        country: row.country,
        reasons: details.reasons,
      };
    });
  }
}

async function insertResult(
  conn: PoolConnection,
  requestId: string,
  { plan, result, checks, decision, reasons }: ProviderDecision,
  at: Date,
): Promise<void> {
  const details: ResultDetails = {
    policyVersion: plan.policyVersion,
    reasons,
    checks,
    flags: result.flags,
    httpStatus: result.httpStatus,
    attemptCount: result.attemptCount,
    errorMessage: result.errorMessage?.slice(0, 500),
  };
  const [inserted] = await conn.execute<ResultSetHeader>(
    `INSERT INTO provider_results
       (request_id, provider_id, mode, status, skip_reason, provider_reference, score, country, is_duplicate,
        vendor_verdict, decision, latency_ms, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      requestId,
      plan.providerId,
      plan.mode,
      result.status,
      result.skipReason ?? null,
      result.providerReference?.slice(0, 128) ?? null,
      result.score ?? null,
      result.country ?? null,
      result.isDuplicate ?? null,
      result.verdict ?? null,
      decision,
      result.latencyMs,
      toJson(details),
      at,
    ],
  );
  if (!result.raw) return;
  await conn.execute(
    `INSERT INTO provider_raw_responses (provider_result_id, request_payload, response_payload, created_at)
     VALUES (?, ?, ?, ?)`,
    [inserted.insertId, toJson(result.raw.request), toJson(result.raw.response), at],
  );
}

/** undefined → NULL. MySQL refuses JSON text with half of a surrogate pair (a cut-off emoji), so those are replaced. */
function toJson(value: unknown): string | null {
  if (value === undefined) return null;
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'string' ? item.replace(/\p{Surrogate}/gu, '\ufffd') : item,
  );
}
