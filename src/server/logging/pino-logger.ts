import pino from 'pino';
import { getEnv } from '../config/env';
import type { Logger } from './logger';

let root: Logger | undefined;

/** JSON logs to stdout. One root logger per process; classes receive children of it. */
export function getRootLogger(): Logger {
  root ??= pino({
    level: getEnv().LOG_LEVEL,
    base: { service: 'verification-service' },
    redact: {
      // Safety net only: don't log these in the first place.
      paths: [
        'token', '*.token', 'tokens', '*.tokens',
        'apiKey', '*.apiKey', 'authorization', '*.authorization',
        'ip', '*.ip', 'ipAddress', '*.ipAddress',
      ],
      censor: '[redacted]',
    },
  });
  return root;
}
