import { assertOk, type HttpResponse } from '../../../clients/http-client';
import type { ResearchDefenderConfig } from '../../../config/env';
import type { Credentials, VerifyContext } from '../../types';
import { type ApiCallResult, BaseVerifier, type BaseVerifierDeps, type MappedFields } from '../../verifier/base-verifier';
import { normalizeCountry } from '../../verifier/normalize';
import type { BrowserLoader } from '../../verifier/verifier';
import { RESEARCH_DEFENDER_LOADER } from './browser-loader';
import { ResearchDefenderCredentialsSchema, ResearchDefenderResponseSchema } from './types';

/**
 * Research Defender adapter: API call + mapping ONLY. Spec: docs/CLASS-ARCHITECTURE.md §4.3 (Adapters).
 *   score             = threat_potential_score   (RISK: higher is worse)
 *   country           = country_code
 *   isDuplicate       = duplicate_score > 0      (within the project, sy_nr)
 *   flags             = failure reason codes
 *   providerReference = respondent_ud
 *   verdict           = none
 *
 * The request URL contains the PRIVATE KEY: never log, store or return it.
 */
export class ResearchDefenderVerifier extends BaseVerifier {
  readonly code = 'research_defender';
  readonly credentialsSchema = ResearchDefenderCredentialsSchema;

  constructor(
    private readonly config: ResearchDefenderConfig,
    deps: BaseVerifierDeps,
  ) {
    super(deps);
  }

  browserLoader(credentials: Credentials): BrowserLoader {
    const { publishableKey } = ResearchDefenderCredentialsSchema.parse(credentials);
    return { source: RESEARCH_DEFENDER_LOADER, config: { env: this.config.env, publishableKey } };
  }

  /** A token works for one search only, so a second try would always fail. */
  protected override isRetryable(): boolean {
    return false;
  }

  protected async callApi(ctx: VerifyContext, signal: AbortSignal): Promise<ApiCallResult> {
    const { privateKey } = ResearchDefenderCredentialsSchema.parse(ctx.credentials);
    const { token, pass } = ctx.clientData ?? {};
    if (!token) throw new Error('Missing token from the browser');
    if (ctx.projectId === undefined || !ctx.uniqueId) throw new Error('Research Defender needs projectId and uniqueId');

    const sent: Record<string, string> = {
      sy_nr: String(ctx.projectId),
      sn_ud: ctx.uniqueId,
      mfr: '1', // every failure reason, not just one
      dupe_details: '1',
    };
    const country = normalizeCountry(ctx.expectedCountry);
    if (country) sent.rt_cy_ce = country;

    const query = new URLSearchParams(sent);
    if (pass) {
      // RD wants it as a parameter NAME. It comes from the browser, so it must not replace one of ours.
      if (query.has(pass)) throw new Error('Invalid pass value from the browser');
      query.append(pass, '');
    }

    const res = await this.deps.http.request({
      method: 'GET',
      url: `https://${this.config.env}.rtymgt.com/api/v3/respondents/search/${encodeURIComponent(privateKey)}?${query}`,
      headers: { token, accept: 'application/json' },
      signal,
    });
    const { status, body } = assertOk(cleaned(res, privateKey));
    return { httpStatus: status, body, sent };
  }

  protected mapResponse(body: unknown): MappedFields {
    const { Respondent, Surveys } = ResearchDefenderResponseSchema.parse(body);
    const survey = Surveys[0]!; // the schema requires one
    const reasons = [survey.failure_reason, survey.multiple_failure_reasons].flat();
    return {
      providerReference: Respondent.respondent_ud ?? undefined,
      score: Respondent.threat_potential_score,
      country: normalizeCountry(Respondent.country_code),
      isDuplicate: survey.duplicate_score > 0,
      flags: [...new Set(reasons.map((r) => String(r ?? '').trim()).filter((r) => r !== ''))],
    };
  }
}

/** The body is stored for debugging, and an error page can repeat the URL: remove the key. Then parse it if needed. */
function cleaned({ status, body }: HttpResponse, privateKey: string): HttpResponse {
  const text = JSON.stringify(body).replaceAll(privateKey, '[redacted]');
  return { status, body: parseTolerant(JSON.parse(text)) };
}

/** RD sometimes adds one stray character after the JSON; the HTTP client then hands over the raw text. */
function parseTolerant(body: unknown): unknown {
  if (typeof body !== 'string') return body;
  for (const text of [body, body.slice(0, -1)]) {
    try {
      return JSON.parse(text);
    } catch {
      // try the next one
    }
  }
  return body; // mapResponse rejects it, and the text is kept for debugging
}
