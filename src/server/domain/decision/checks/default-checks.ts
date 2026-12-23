import type { CheckMap } from './check';
import { CountryCheck } from './country-check';
import { DuplicateCheck } from './duplicate-check';
import { ScoreCheck } from './score-check';
import { VerdictCheck } from './verdict-check';

/**
 * check_type (DB) → the check that runs it.
 * A new check = one class + one line here + one value in CheckType and the check_type ENUM.
 * TypeScript refuses to compile if a CheckType has no entry.
 */
export const defaultChecks: CheckMap = {
  SCORE: new ScoreCheck(),
  COUNTRY: new CountryCheck(),
  DUPLICATE: new DuplicateCheck(),
  VERDICT: new VerdictCheck(),
};
