import { clientInfo, preflightResponse, readJson, withCors, withErrorHandling } from '@/server/application/http';
import { VerifyRequestSchema } from '@/server/application/schemas';
import { getContainer } from '@/server/container';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /v1/verify: called by our script in the visitor's browser. The reply must never contain the decision. */
export const POST = withCors(
  withErrorHandling(async (req: Request) => {
    const request = VerifyRequestSchema.parse(await readJson(req));
    await getContainer().verificationService.complete(request, clientInfo(req));
    return Response.json({ status: 'COMPLETED' });
  }),
);

export const OPTIONS = preflightResponse;
