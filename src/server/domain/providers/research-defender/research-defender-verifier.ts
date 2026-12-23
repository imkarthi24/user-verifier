import type { ResearchDefenderConfig } from '../../../config/env';
import { NotImplementedError } from '../../../shared/errors';
import type { VerifyContext } from '../../types';
import { type ApiCallResult, BaseVerifier, type BaseVerifierDeps, type MappedFields } from '../../verifier/base-verifier';
import type { ClientAsset } from '../../verifier/verifier';

/**
 * Research Defender adapter: API call + mapping ONLY. Spec: docs/CLASS-ARCHITECTURE.md §4.3 (Adapters).
 * Mapping (confirm against real sandbox responses saved in ./__fixtures__):
 *   score             = threat_potential_score
 *   country           = country_code             ('WW' / '' → undefined)
 *   isDuplicate       = duplicate_score > 0      (send projectId so RD dedupes within the project)
 *   verdict           = none
 *   flags             = failure reasons
 *   providerReference = request id
 * Open item: confirm RD supports a server-side search with the browser token + respondent IP.
 */
export class ResearchDefenderVerifier extends BaseVerifier {
  readonly code = 'research_defender';

  constructor(
    private readonly config: ResearchDefenderConfig,
    deps: BaseVerifierDeps,
  ) {
    super(deps);
  }

  clientAssets(): ClientAsset[] {
    void this.config;
    // TODO(3b): RD token script with the PUBLIC key only. The private key never leaves the server.
    throw new NotImplementedError('ResearchDefenderVerifier.clientAssets', '3b');
  }

  protected async callApi(_ctx: VerifyContext, _signal: AbortSignal): Promise<ApiCallResult> {
    // TODO(3b): server-side search with ctx.token, ctx.ip, ctx.projectId.
    throw new NotImplementedError('ResearchDefenderVerifier.callApi', '3b');
  }

  protected mapResponse(_body: unknown): MappedFields {
    // TODO(3b): validate the body with a zod schema in ./types.ts, then map as described above.
    throw new NotImplementedError('ResearchDefenderVerifier.mapResponse', '3b');
  }
}
