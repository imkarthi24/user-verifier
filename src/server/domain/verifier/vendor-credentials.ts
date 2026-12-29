import type { SecretStore } from '../../clients/secret-store';
import type { Logger } from '../../logging/logger';
import type { Clock } from '../../shared/clock';
import type { Credentials } from '../types';
import { describeError } from './failures';
import type { VerifierRegistry } from './verifier-registry';

const FRESH_MS = 5 * 60_000; // a changed key is picked up within this time
const RETRY_MS = 30_000; // after a missing secret or a failed read
const MAX_STALE_MS = 60 * 60_000; // how long the last good keys are used while they can't be read again

interface Entry {
  value: Credentials | null;
  loadedAt: number;
  freshUntil: number;
}

export interface VendorCredentialsDeps {
  secrets: SecretStore;
  registry: Pick<VerifierRegistry, 'get'>;
  clock: Clock;
  log: Logger;
}

/**
 * Each requester has its own account at each vendor. One secret per provider + requester holds that
 * account's keys as JSON, e.g. vendor-verisoul-tpsweb = {"apiKey":"…","projectId":"…"}.
 */
export class VendorCredentials {
  private readonly entries = new Map<string, Entry>();
  private readonly loading = new Map<string, Promise<Credentials | null>>();

  constructor(private readonly deps: VendorCredentialsDeps) {}

  /**
   * null = no usable keys: the provider must be skipped. Never throws, and never returns another requester's keys.
   * If the store is down or the new value is invalid, the last good keys are used for up to an hour.
   * A deleted secret takes effect at the next read.
   */
  async get(providerCode: string, requesterCode: string): Promise<Credentials | null> {
    const name = secretName(providerCode, requesterCode);
    const entry = this.entries.get(name);
    if (entry && this.deps.clock.nowMs() < entry.freshUntil) return entry.value;

    let load = this.loading.get(name); // one read at a time per secret
    if (!load) {
      load = this.load(name, providerCode, entry).finally(() => this.loading.delete(name));
      this.loading.set(name, load);
    }
    return load;
  }

  private async load(name: string, providerCode: string, previous: Entry | undefined): Promise<Credentials | null> {
    const { secrets, clock, log } = this.deps;
    try {
      const text = await secrets.get(name);
      const now = clock.nowMs();
      if (text === null) {
        log.error({ secret: name }, 'vendor keys are missing; provider skipped for this requester');
        this.entries.set(name, { value: null, loadedAt: now, freshUntil: now + RETRY_MS });
        return null;
      }
      const value = this.parse(text, providerCode);
      this.entries.set(name, { value, loadedAt: now, freshUntil: now + FRESH_MS });
      return value;
    } catch (err) {
      const now = clock.nowMs();
      const keep = previous?.value && now - previous.loadedAt < MAX_STALE_MS ? previous : undefined;
      log.error(
        { secret: name, errorMessage: describeError(err) },
        keep ? 'vendor keys could not be read; using the last good ones' : 'vendor keys could not be read; provider skipped for this requester',
      );
      this.entries.set(name, { value: keep?.value ?? null, loadedAt: keep?.loadedAt ?? now, freshUntil: now + RETRY_MS });
      return keep?.value ?? null;
    }
  }

  /** Error messages must not contain any part of the secret. */
  private parse(text: string, providerCode: string): Credentials {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('The secret is not valid JSON'); // the original message quotes the text
    }
    const parsed = this.deps.registry.get(providerCode).credentialsSchema.safeParse(json);
    if (parsed.success) return parsed.data;
    const fields = parsed.error.issues.map((issue) => issue.path.join('.') || issue.code);
    throw new Error(`The secret is missing or has invalid fields: ${fields.join(', ')}`);
  }
}

/** Key Vault allows letters, digits and hyphens only: research_defender + TPS_REG → vendor-research-defender-tps-reg */
export function secretName(providerCode: string, requesterCode: string): string {
  return `vendor-${providerCode}-${requesterCode}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}
