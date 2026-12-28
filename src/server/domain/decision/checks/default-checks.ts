import type { CheckMap } from './check';
import { CountryCheck } from './country-check';
import { DuplicateCheck } from './duplicate-check';
import { ScoreCheck } from './score-check';
import { VerdictCheck } from './verdict-check';

/**
 * "type" in policies.checks → the check that runs it.
 * A new check = one class + one line here + one value in CheckType.
 * TypeScript refuses to compile if a CheckType has no entry.
 */
export const defaultChecks: CheckMap = {
  SCORE: new ScoreCheck(),
  COUNTRY: new CountryCheck(),
  DUPLICATE: new DuplicateCheck(),
  VERDICT: new VerdictCheck(),
};
