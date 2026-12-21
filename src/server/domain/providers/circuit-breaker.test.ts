import { describe, it } from 'vitest';

/** Build step 2b. Use FakeClock from shared/clock.ts; no real waiting. */
describe('CircuitBreaker', () => {
  it.todo('starts closed: canCall() is true');
  it.todo('stays closed below minCalls even if every call fails');
  it.todo('opens at ≥ minCalls with failure ratio ≥ 0.5 within the window');
  it.todo('ignores calls older than windowMs');
  it.todo('while open: canCall() is false');
  it.todo('after openMs: half-open, exactly one canCall() is true');
  it.todo('half-open trial success → closed with a fresh window');
  it.todo('half-open trial failure → open again for openMs');
});
