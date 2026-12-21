import type { CheckType } from '../types';
import type { Check } from './checks/check';
import { CountryCheck } from './checks/country-check';
import { DuplicateCheck } from './checks/duplicate-check';
import { ScoreCheck } from './checks/score-check';
import { VerdictCheck } from './checks/verdict-check';

/** check_type → Check. A new check = one class + one line in defaultChecks() + one value in the check_type ENUM. */
export class CheckRegistry {
  private readonly checks = new Map<CheckType, Check<unknown>>();

  constructor(checks: Check<unknown>[]) {
    for (const check of checks) {
      if (this.checks.has(check.type)) throw new Error(`Check ${check.type} registered twice`);
      this.checks.set(check.type, check);
    }
  }

  static defaultChecks(): CheckRegistry {
    return new CheckRegistry([new ScoreCheck(), new CountryCheck(), new DuplicateCheck(), new VerdictCheck()]);
  }

  get(type: CheckType): Check<unknown> {
    const check = this.checks.get(type);
    if (!check) throw new Error(`No check registered for type ${type}`);
    return check;
  }

  isKnownType(type: string): type is CheckType {
    return this.checks.has(type as CheckType);
  }

  /** Used by PolicyService when loading config. Throws a ZodError for bad params. */
  validateParams(type: CheckType, params: unknown): unknown {
    return this.get(type).paramsSchema.parse(params ?? {});
  }
}
