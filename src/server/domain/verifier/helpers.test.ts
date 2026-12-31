import { expect, it } from 'vitest';
import { normalizeCountry } from './helpers';

it.each([
  ['IN', 'IN'],
  [' us ', 'US'],
  ['WW', undefined],
  ['ww', undefined],
  ['', undefined],
  ['India', undefined],
  [null, undefined],
  [undefined, undefined],
])('normalizeCountry(%j) → %j', (input, expected) => {
  expect(normalizeCountry(input)).toBe(expected);
});
