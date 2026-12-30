import { readJson, withErrorHandling } from '@/server/application/http';
import { CallerInputSchemas } from '@/server/application/schemas';
import { getContainer } from '@/server/container';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /v1/verifications: the caller's server registers a verification before it shows the page. */
export const POST = withErrorHandling(async (req: Request) => {
  const { authenticator, verificationService } = getContainer();
  const requester = await authenticator.authenticate(req.headers.get('authorization'));
  const input = CallerInputSchemas[requester.flow].parse(await readJson(req));
  return Response.json(await verificationService.create(requester, input), { status: 201 });
});
