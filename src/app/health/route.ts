import { withErrorHandling } from '@/server/application/http';
import { getPool } from '@/server/db/pool';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /health: 200 when the database answers, 503 otherwise. For load balancers and container health checks. */
export const GET = withErrorHandling(async () => {
  try {
    await getPool().query('SELECT 1');
    return Response.json({ status: 'ok' });
  } catch {
    return Response.json({ status: 'degraded', database: 'unreachable' }, { status: 503 });
  }
});
