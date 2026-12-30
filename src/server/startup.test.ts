import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeVerifier } from './domain/providers/fake/fake-verifier';
import { VerifierRegistry } from './domain/verifier/verifier-registry';
import { silentLogger } from './logging/logger';

const fake = vi.hoisted(() => ({ getContainer: vi.fn() }));
vi.mock('./container', () => fake);

import { startOrExit } from './startup';

const registry = new VerifierRegistry();
registry.register(new FakeVerifier('verisoul'));
const containerWith = (activeProviderCodes: () => Promise<string[]>) => ({ configRepo: { activeProviderCodes }, registry, log: silentLogger });

const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

beforeEach(() => vi.clearAllMocks());

describe('startOrExit', () => {
  it('keeps running when every check passes', async () => {
    fake.getContainer.mockReturnValue(containerWith(async () => ['verisoul']));
    await startOrExit();
    expect(exit).not.toHaveBeenCalled();
  });

  it.each([
    ['the env is invalid', () => { throw new Error('Invalid environment configuration'); }],
    ['the database is unreachable', () => containerWith(async () => { throw new Error('ECONNREFUSED'); })],
    ['an active provider has no adapter', () => containerWith(async () => ['verisoul', 'new_vendor'])],
  ])('exits with the reason when %s', async (_name, getContainer) => {
    fake.getContainer.mockImplementation(getContainer);
    await startOrExit();
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(consoleError).toHaveBeenCalledOnce();
  });
});
