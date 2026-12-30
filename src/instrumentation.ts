/** Next.js calls register() once when a server instance starts, before it serves requests. */
export async function register(): Promise<void> {
  // Node runtime only, and not while `next build` is collecting pages (no DB is needed to build).
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build') return;

  const { startOrExit } = await import('./server/startup');
  await startOrExit();
}
