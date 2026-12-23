import type { Verifier } from './verifier';

/** Provider code → adapter. Filled once at startup in container.ts. */
export class VerifierRegistry {
  private readonly verifiers = new Map<string, Verifier>();

  register(verifier: Verifier): void {
    if (this.verifiers.has(verifier.code)) {
      throw new Error(`A verifier for provider "${verifier.code}" is already registered`);
    }
    this.verifiers.set(verifier.code, verifier);
  }

  /** Throws for an unknown code. That is a startup/config bug, never a runtime condition. */
  get(code: string): Verifier {
    const verifier = this.verifiers.get(code);
    if (!verifier) throw new Error(`No verifier registered for provider "${code}"`);
    return verifier;
  }

  has(code: string): boolean {
    return this.verifiers.has(code);
  }

  codes(): string[] {
    return [...this.verifiers.keys()].sort();
  }

  /** Called at startup with the active providers.code values. Any provider without an adapter stops the app. */
  assertCovers(activeProviderCodes: string[]): void {
    const missing = activeProviderCodes.filter((code) => !this.verifiers.has(code));
    if (missing.length > 0) {
      throw new Error(
        `Active providers without a registered adapter: ${missing.join(', ')}. ` +
          'Check that their env variables are set (see .env.example) and that container.ts registers them.',
      );
    }
  }
}
