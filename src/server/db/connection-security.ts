/**
 * How to protect the login and data on the way to MySQL. Decided by the address, so there is no setting to forget:
 *   this machine    plain connection. MySQL needs its public key for the first login after a restart.
 *   anywhere else   always encrypted, and the server's certificate must be valid for its host name.
 * No imports here: scripts/*.mjs load this file directly with Node.
 */
export function connectionSecurity(databaseUrl: string) {
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(databaseUrl).hostname.toLowerCase());
  return isLocal ? { allowPublicKeyRetrieval: true } : { ssl: { rejectUnauthorized: true, verifyIdentity: true } };
}
