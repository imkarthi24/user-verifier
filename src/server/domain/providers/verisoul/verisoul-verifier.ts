import type { VerisoulConfig } from '../../../config/env';
import { NotImplementedError } from '../../../shared/errors';
import type { VerifyContext } from '../../types';
import { type ApiCallResult, BaseVerifier, type BaseVerifierDeps, type MappedFields } from '../../verifier/base-verifier';
import type { ClientAsset } from '../../verifier/verifier';

/**
 * Verisoul adapter: API call + mapping ONLY. Spec: docs/CLASS-ARCHITECTURE.md §4.3 (Adapters).
 * Mapping (confirm against real sandbox responses saved in ./__fixtures__):
 *   score             = account_score × 100      (open item: confirm scale and direction)
 *   country           = true_country_code        ('WW' / '' → undefined)
 *   isDuplicate       = multi-account flag
 *   verdict           = decision (REAL / FAKE)
 *   flags             = risk signals (vpn, location_spoofing, ...)
 *   providerReference = session id
 */
export class VerisoulVerifier extends BaseVerifier {
  readonly code = 'verisoul';

  constructor(
    private readonly config: VerisoulConfig,
    deps: BaseVerifierDeps,
  ) {
    super(deps);
  }

  clientAssets(): ClientAsset[] {
    void this.config;
    // TODO(3a): SDK script URL from Verisoul docs; init with projectId / publicKey / env from this.config.
    throw new NotImplementedError('VerisoulVerifier.clientAssets', '3a');
  }

  protected async callApi(_ctx: VerifyContext, _signal: AbortSignal): Promise<ApiCallResult> {
    // TODO(3a): POST session/authenticate with ctx.token, using this.deps.http and this.config.apiKey.
    throw new NotImplementedError('VerisoulVerifier.callApi', '3a');
  }

  protected mapResponse(_body: unknown): MappedFields {
    // TODO(3a): validate the body with a zod schema in ./types.ts, then map as described above.
    throw new NotImplementedError('VerisoulVerifier.mapResponse', '3a');
  }
}
