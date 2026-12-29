import { beforeEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../../shared/clock';
import { CircuitBreaker, CircuitBreakers } from './circuit-breaker';

const options = { windowMs: 30_000, failureRatio: 0.5, minCalls: 4, openMs: 10_000 };

describe('CircuitBreaker', () => {
  let clock: FakeClock;
  let breaker: CircuitBreaker;

  beforeEach(() => {
    clock = new FakeClock();
    breaker = new CircuitBreaker(options, clock);
  });

  const record = (...outcomes: boolean[]) => outcomes.forEach((ok) => breaker.record(ok));
  const openIt = () => record(false, false, false, false);

  it('starts closed: canCall() is true', () => {
    expect(breaker.canCall()).toBe(true);
  });

  it('stays closed below minCalls even if every call fails', () => {
    record(false, false, false);
    expect(breaker.canCall()).toBe(true);
  });

  it('opens at minCalls when exactly failureRatio failed', () => {
    record(true, true, false);
    expect(breaker.canCall()).toBe(true);
    record(false);
    expect(breaker.canCall()).toBe(false);
  });

  it('stays closed at minCalls when fewer than failureRatio failed', () => {
    record(true, true, true, false);
    expect(breaker.canCall()).toBe(true);
  });

  it('ignores failures older than windowMs', () => {
    record(false, false, false);
    clock.advance(options.windowMs + 1);
    record(false);
    expect(breaker.canCall()).toBe(true); // only 1 call left in the window

    record(true, true, true); // 1 of 4 failed; the 3 old failures must not count
    expect(breaker.canCall()).toBe(true);
  });

  it('the window rolls: a call exactly windowMs old still counts', () => {
    record(false, false, false);
    clock.advance(options.windowMs);
    record(false);
    expect(breaker.canCall()).toBe(false);
  });

  it('while open: canCall() is false until openMs has passed', () => {
    openIt();
    expect(breaker.canCall()).toBe(false);
    clock.advance(options.openMs - 1);
    expect(breaker.canCall()).toBe(false);
  });

  it('after openMs: half-open, exactly one canCall() is true', () => {
    openIt();
    clock.advance(options.openMs);
    expect(breaker.canCall()).toBe(true);
    expect(breaker.canCall()).toBe(false);
    expect(breaker.canCall()).toBe(false);
  });

  it('half-open trial success → closed with a fresh window', () => {
    openIt();
    clock.advance(options.openMs);
    breaker.canCall();
    record(true);
    expect(breaker.canCall()).toBe(true);

    record(false, false, false); // the failures from before it opened are gone
    expect(breaker.canCall()).toBe(true);
    record(false);
    expect(breaker.canCall()).toBe(false);
  });

  it('half-open trial failure → open again for openMs', () => {
    openIt();
    clock.advance(options.openMs);
    breaker.canCall();
    record(false);
    expect(breaker.canCall()).toBe(false);
    clock.advance(options.openMs - 1);
    expect(breaker.canCall()).toBe(false);
    clock.advance(1);
    expect(breaker.canCall()).toBe(true);
  });

  it('ignores late results of calls that started before it opened', () => {
    openIt();
    record(true); // must not close it
    expect(breaker.canCall()).toBe(false);

    clock.advance(options.openMs - 1);
    record(false); // must not extend the open period
    clock.advance(1);
    expect(breaker.canCall()).toBe(true);
  });
});

it('CircuitBreakers: one requester opening its breaker does not affect another', () => {
  const clock = new FakeClock();
  const breakers = new CircuitBreakers(
    () => new CircuitBreaker({ windowMs: 1000, failureRatio: 0.5, minCalls: 1, openMs: 1000 }, clock),
  );
  breakers.for('TPSWEB').record(false);
  expect(breakers.for('TPSWEB').canCall()).toBe(false);
  expect(breakers.for('MDFLSS').canCall()).toBe(true);
});
