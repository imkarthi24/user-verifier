import { withErrorHandling } from '@/server/application/http';
import { getContainer } from '@/server/container';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/sdk.js?requester=TPSWEB&market=IN: the script for the caller's page. Public; contains no secrets. */
export const GET = withErrorHandling(async (req: Request) => {
  const query = new URL(req.url).searchParams;
  const { source, etag, cacheable } = await getContainer().sdkScriptService.getScript(
    query.get('requester') ?? '',
    (query.get('market') ?? '').toUpperCase(),
  );
  const headers = {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': cacheable ? 'public, max-age=60' : 'no-store',
    ETag: etag,
  };
  // includes: a proxy that compresses the script may send the tag back as W/"…"
  if (req.headers.get('if-none-match')?.includes(etag)) return new Response(null, { status: 304, headers });
  return new Response(source, { headers });
});
