// Makes a vendor response safe to commit. Keeps only what is known to be harmless, so a field the
// vendor adds later is replaced rather than leaked.
const KEEP_TEXT = new Set([
  'decision', 'true_country_code', 'country_code', 'country', 'countries', 'continent',
  'source', 'source_version', 'connection_type', 'category',
]);
const REPLACE_NUMBER = new Set(['latitude', 'longitude']);

/** Text → 'redacted'. Numbers are kept only from 0 to 1 (scores and flags); others become 1. */
export function redactSample(value, key = '') {
  if (Array.isArray(value)) return value.map((item) => redactSample(item, key));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactSample(item, name)]));
  }
  if (typeof value === 'string') return value === '' || KEEP_TEXT.has(key) ? value : 'redacted';
  if (typeof value === 'number') {
    if (REPLACE_NUMBER.has(key)) return 0;
    return value >= 0 && value <= 1 ? value : 1;
  }
  return value;
}
