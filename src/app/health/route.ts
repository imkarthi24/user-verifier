import { withErrorHandling } from '@/server/application/http';
import { getPool } from '@/server/db/pool';
import { getRootLogger } from '@/server/logging/pino-logger';
import { within } from '@/server/shared/within';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /health: 200 when the database answers within 2 s, 503 otherwise. For load balancers and container health checks. */
export const GET = withErrorHandling(async () => {
  try {
    await within(2_000, getPool().query('SELECT 1'));
    return Response.json({ status: 'ok' });
  } catch (err) {
    getRootLogger().error({ err }, 'health check failed: the database did not answer');
    return Response.json({ status: 'degraded', database: 'unreachable' }, { status: 503 });
  }
});
