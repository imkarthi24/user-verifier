import { describe, expect, it } from 'vitest';
import { FakeVerifier } from '../providers/fake/fake-verifier';
import { VerifierRegistry } from './verifier-registry';

describe('VerifierRegistry', () => {
  it('rejects registering the same provider twice', () => {
    const registry = new VerifierRegistry();
    registry.register(new FakeVerifier('verisoul'));
    expect(() => registry.register(new FakeVerifier('verisoul'))).toThrow(/already registered/);
  });

  it('throws for an unknown provider', () => {
    expect(() => new VerifierRegistry().get('nope')).toThrow(/No verifier registered/);
  });

  it('assertCovers passes when every active provider has an adapter, and names the missing ones otherwise', () => {
    const registry = new VerifierRegistry();
    registry.register(new FakeVerifier('verisoul'));
    expect(() => registry.assertCovers(['verisoul'])).not.toThrow();
    expect(() => registry.assertCovers(['verisoul', 'research_defender'])).toThrow(/research_defender/);
  });
});
