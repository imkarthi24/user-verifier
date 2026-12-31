import { expect, it } from 'vitest';
import { connectionSecurity } from './connection-security';

it.each(['127.0.0.1:3306', 'localhost', 'LOCALHOST:3306', '[::1]:3306'])('%s is this machine: no encryption', (host) => {
  expect(connectionSecurity(`mysql://u:p@${host}/db`)).toEqual({ allowPublicKeyRetrieval: true });
});

it.each(['db.mysql.database.azure.com', '10.0.0.4:3306', 'localhost.example.test', '127.0.0.1.example.test'])(
  '%s is another machine: encrypted, certificate checked, and the URL cannot switch that off',
  (host) => {
    expect(connectionSecurity(`mysql://u:p@${host}/db?ssl=false&allowPublicKeyRetrieval=true`)).toEqual({
      ssl: { rejectUnauthorized: true, verifyIdentity: true },
    });
  },
);
