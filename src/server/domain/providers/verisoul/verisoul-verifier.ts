import { assertOk } from '../../../clients/http-client';
import type { VerisoulConfig } from '../../../config/env';
import type { Credentials, NormalizedResult, VerifyContext } from '../../types';
import { type ApiCallResult, BaseVerifier, type BaseVerifierDeps, type MappedFields } from '../../verifier/base-verifier';
import { normalizeCountry } from '../../verifier/normalize';
import type { BrowserLoader } from '../../verifier/verifier';
import { VERISOUL_LOADER } from './browser-loader';
import { VerisoulCredentialsSchema, type VerisoulRequest, VerisoulResponseSchema } from './types';

/** Same cut-off as the calling apps use today. Recorded only: no check reads it for Verisoul. */
const MULTI_ACCOUNT_THRESHOLD = 0.5;

/**
 * Verisoul adapter: API call + mapping ONLY. Spec: docs/CLASS-ARCHITECTURE.md §4.3 (Adapters).
 *   verdict           = decision              (Real / Fake; '' → undefined; anything else, e.g. Suspicious → OTHER)
 *   score             = account_score × 100   (RISK: higher is worse)
 *   country           = session.true_country_code
 *   isDuplicate       = multiple_accounts ≥ 0.5
 *   flags             = names of the risk signals that are true
 *   providerReference = session id
 *
 * Uses the legacy API, which Verisoul supports until 2027-03-31 (docs/PENDING-DECISIONS.md #10).
 */
export class VerisoulVerifier extends BaseVerifier {
  readonly code = 'verisoul';
  readonly credentialsSchema = VerisoulCredentialsSchema;

  constructor(
    private readonly config: VerisoulConfig,
    deps: BaseVerifierDeps,
  ) {
    super(deps);
  }

  browserLoader(credentials: Credentials): BrowserLoader {
    const { projectId } = VerisoulCredentialsSchema.parse(credentials);
    return { source: VERISOUL_LOADER, config: { sdkHost: this.config.sdkHost, projectId } };
  }

  protected async callApi(ctx: VerifyContext, signal: AbortSignal): Promise<ApiCallResult> {
    const { apiKey } = VerisoulCredentialsSchema.parse(ctx.credentials);
    const body = buildRequest(ctx);
    const res = assertOk(
      await this.deps.http.request({
        method: 'POST',
        url: `${this.config.apiUrl.replace(/\/+$/, '')}/session/authenticate`,
        headers: { 'x-api-key': apiKey, accept: 'application/json' },
        body,
        signal,
      }),
    );
    return { httpStatus: res.status, body: res.body, sent: body };
  }

  protected mapResponse(body: unknown): MappedFields {
    const { session_id, decision, account_score, multiple_accounts, session } = VerisoulResponseSchema.parse(body);
    return {
      providerReference: session_id,
      verdict: toVerdict(decision),
      score: account_score == null ? undefined : Math.round(account_score * 10_000) / 100,
      country: normalizeCountry(session.true_country_code),
      isDuplicate: multiple_accounts == null ? undefined : multiple_accounts >= MULTI_ACCOUNT_THRESHOLD,
      flags: Object.entries(session.risk_signals ?? {})
        .filter(([, raised]) => raised === true)
        .map(([name]) => name.toLowerCase()),
    };
  }
}

/** Same request as the calling apps send today, so accounts keep their history at Verisoul. */
function buildRequest(ctx: VerifyContext): VerisoulRequest {
  const { clientData, projectId, uniqueId, sampleId, campaignId } = ctx;
  if (!clientData?.sessionId) throw new Error('Missing sessionId from the browser');
  const accountId = accountIdFor(ctx);

  const metadata = {
    UniqueId: uniqueId,
    ProjectId: projectId,
    SampleId: sampleId,
    CampaignId: campaignId,
    Country: normalizeCountry(ctx.expectedCountry),
  };
  return {
    session_id: clientData.sessionId,
    account: {
      id: accountId,
      ...(projectId === undefined ? {} : { group: String(projectId) }),
      metadata: Object.fromEntries(
        Object.entries(metadata).flatMap(([name, value]) => (value === undefined ? [] : [[name, String(value)]])),
      ),
    },
  };
}

/** Surveys: one account per panelist and project. Registrations have neither yet, so the uniqueId is used. */
function accountIdFor({ panelistId, projectId, uniqueId }: VerifyContext): string {
  if (panelistId !== undefined && projectId !== undefined) return `${panelistId}-${projectId}`;
  if (panelistId === undefined && projectId === undefined && uniqueId) return uniqueId;
  throw new Error('Verisoul needs panelistId and projectId, or only a uniqueId');
}

function toVerdict(decision: string | null): NormalizedResult['verdict'] {
  switch (decision?.trim().toLowerCase() ?? '') {
    case '':
      return undefined;
    case 'real':
      return 'REAL';
    case 'fake':
      return 'FAKE';
    default:
      return 'OTHER';
  }
}
