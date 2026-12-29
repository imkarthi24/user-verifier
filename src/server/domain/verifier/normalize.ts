/** Small conversions shared by the adapters' mapResponse(). */

/** ISO-2 in upper case. Vendors use '' or 'WW' (worldwide) for "unknown" → undefined. */
export function normalizeCountry(code: string | null | undefined): string | undefined {
  const iso = code?.trim().toUpperCase();
  return iso && iso !== 'WW' && /^[A-Z]{2}$/.test(iso) ? iso : undefined;
}
