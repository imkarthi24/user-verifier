import { withErrorHandling } from '@/server/application/http';
import { getContainer } from '@/server/container';
import { ValidationError } from '@/server/shared/errors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/client/config?requester=TPSWEB&market=IN: which browser SDKs to load. Called by verification.js. */
export const GET = withErrorHandling(async (req: Request) => {
  const params = new URL(req.url).searchParams;
  const requester = params.get('requester');
  const market = params.get('market');
  if (!requester || !market) throw new ValidationError('Query parameters "requester" and "market" are required');

  const config = await getContainer().clientConfigService.getConfig(requester, market.toUpperCase(), req.headers.get('origin'));
  // TODO(4): CORS headers for the requester's allowed origin (Access-Control-Allow-Origin, Vary: Origin).
  return Response.json(config, { headers: { 'Cache-Control': 'private, max-age=30' } });
});
