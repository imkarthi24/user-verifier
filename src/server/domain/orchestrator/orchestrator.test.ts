import { describe, expect, it } from 'vitest';
import { silentLogger } from '../../logging/logger';
import { aPlan } from '../../testing/builders';
import { FakeVerifier } from '../providers/fake/fake-verifier';
import { VerifierRegistry } from '../verifier/verifier-registry';
import { Orchestrator } from './orchestrator';

const ctx = () => ({ publicId: 'X', requesterCode: 'TPSWEB', credentials: {} });

describe('Orchestrator', () => {
  it('passes timeout and retries from the plan to the verifier', async () => {
    const registry = new VerifierRegistry();
    const v = new FakeVerifier('verisoul');
    registry.register(v);

    await new Orchestrator(registry, silentLogger).run([aPlan({ timeoutMs: 1234, maxRetries: 2 })], ctx);

    expect(v.calls[0]?.opts).toEqual({ timeoutMs: 1234, maxRetries: 2 });
  });

  it('turns a throwing verifier into an ERROR result instead of failing', async () => {
    const registry = new VerifierRegistry();
    registry.register(new FakeVerifier('verisoul', () => { throw new Error('boom'); }));

    const [execution] = await new Orchestrator(registry, silentLogger).run([aPlan()], ctx);

    expect(execution?.result).toMatchObject({ status: 'ERROR', errorMessage: 'boom' });
  });

  it('turns an unregistered provider into an ERROR result instead of failing', async () => {
    const [execution] = await new Orchestrator(new VerifierRegistry(), silentLogger).run([aPlan({ code: 'nope' })], ctx);

    expect(execution?.result.status).toBe('ERROR');
  });

  it('returns nothing for no plans', async () => {
    expect(await new Orchestrator(new VerifierRegistry(), silentLogger).run([], ctx)).toEqual([]);
  });
});
