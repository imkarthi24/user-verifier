import { getContainer } from './container';

/**
 * Runs once when the server starts, before it serves requests (from src/instrumentation.ts):
 * the env is valid, the objects can be built, the database answers, and every active provider has an adapter.
 */
export async function startup(): Promise<void> {
  const container = getContainer(); // validates the env
  const active = await container.configRepo.activeProviderCodes();
  container.registry.assertCovers(active);
  container.log.info({ providers: container.registry.codes(), activeInDb: active }, 'VerificationService started');
}

/**
 * Stops the process when startup() fails, so that the platform starts it again. Without this Next.js keeps
 * running and answers 500 to everything, also after the cause (e.g. a short database outage) is gone.
 */
export async function startOrExit(): Promise<void> {
  try {
    await startup();
  } catch (err) {
    console.error('VerificationService could not start:', err); // not our logger: it needs a valid env
    process.exit(1);
  }
}
