/**
 * The logging interface classes depend on. The real implementation is pino (logging/pino-logger.ts).
 * Always log an object first, then a message:  log.info({ provider, latencyMs }, 'provider called')
 * Never log tokens, API keys or raw IPs (pino redacts the common field names, but don't rely on it).
 */
export interface Logger {
  debug(obj: object, msg?: string): void;
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
  child(bindings: Record<string, unknown>): Logger;
}

/** For tests. */
export const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => silentLogger,
};
