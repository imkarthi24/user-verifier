import { readJson, withErrorHandling } from '@/server/application/http';
import { VerificationRequestSchema } from '@/server/application/schemas';
import { getContainer } from '@/server/container';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /v1/verify: run one verification. Thin on purpose: no business logic here. */
export const POST = withErrorHandling(async (req: Request) => {
  const { authenticator, verificationService } = getContainer();
  const requester = await authenticator.authenticate(req.headers.get('authorization'));
  const input = VerificationRequestSchema.parse(await readJson(req));
  const result = await verificationService.verify(requester, input);
  return Response.json(result);
});
