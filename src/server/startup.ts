import { getContainer } from './container';
import { getEnv } from './config/env';

/**
 * Runs once when the server starts (from src/instrumentation.ts). Any throw here stops the app,
 * which is the point: config bugs fail the deploy, not a respondent.
 */
export async function startup(): Promise<void> {
  getEnv(); // 1. env is complete and valid
  const container = getContainer(); // 2. objects build (and provider env is all-or-nothing)
  const active = await container.configRepo.activeProviderCodes(); // 3. DB reachable
  container.registry.assertCovers(active); // 4. every active provider has an adapter
  container.log.info({ providers: container.registry.codes(), activeInDb: active }, 'VerificationService started');
}
