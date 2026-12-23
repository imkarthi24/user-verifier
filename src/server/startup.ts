import { getContainer } from './container';
import { getEnv } from './config/env';

/**
 * Runs once when the server starts (from src/instrumentation.ts). 
 * Any throw here stops the app,
 */

export async function startup(): Promise<void> {
  // 1. env is complete and valid
  // 2. objects build (and provider env is all-or-nothing)
  getEnv(); 
  const container = getContainer(); 
  const active = await container.configRepo.activeProviderCodes(); 
  container.registry.assertCovers(active); // 4. every active provider has an adapter
  container.log.info({ providers: container.registry.codes(), activeInDb: active }, 'VerificationService started');
}
