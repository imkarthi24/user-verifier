import { withErrorHandling } from '@/server/application/http';
import { getContainer } from '@/server/container';
import { NotFoundError } from '@/server/shared/errors';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /v1/verifications/:id: look up a result. A requester can only read its own. */
export const GET = withErrorHandling(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { authenticator, verificationService } = getContainer();
  const requester = await authenticator.authenticate(req.headers.get('authorization'));
  const { id } = await ctx.params;
  const record = await verificationService.getById(id, requester);
  if (!record) throw new NotFoundError('Verification not found');
  return Response.json(record);
});
