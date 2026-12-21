import type { Pool } from 'mysql2/promise';
import type { VerificationRecord, VerificationRecordToSave } from '../domain/types';
import { NotImplementedError } from '../shared/errors';

/** Writes and reads verification results. Spec: docs/DB-SCHEMA.md §3.D. */
export class VerificationRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * ONE transaction (withTransaction from ./db):
   *   1. INSERT verification_requests → its id
   *   2. INSERT provider_results, one per provider in outcome.providers
   *   3. INSERT provider_raw_responses for results that have raw data
   */
  async save(_record: VerificationRecordToSave): Promise<void> {
    void this.pool;
    // TODO(3c)
    throw new NotImplementedError('VerificationRepository.save', '3c');
  }

  /** Scoped to the requester: a caller can only read its own results. */
  async findByPublicId(_publicId: string, _requesterId: number): Promise<VerificationRecord | null> {
    // TODO(3c)
    throw new NotImplementedError('VerificationRepository.findByPublicId', '3c');
  }
}
