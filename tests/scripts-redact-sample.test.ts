import { expect, it } from 'vitest';
import { redactSample } from '../scripts/redact-sample.mjs';
import sample from '../src/server/domain/providers/verisoul/__fixtures__/documented-real.json';

it('keeps what the adapter maps and replaces everything that could identify someone', () => {
  const safe = redactSample(sample);
  expect(safe).toMatchObject({
    session_id: 'redacted',
    decision: 'Real',
    account_score: 0.17,
    session: {
      true_country_code: 'US',
      network: { ip_address: 'redacted', asn: 1 },
      location: { city: 'redacted', latitude: 0, longitude: 0 },
      risk_signals: sample.session.risk_signals,
    },
  });
  const text = JSON.stringify(safe);
  for (const personal of [sample.session.network.ip_address, sample.session.device_id, sample.session.browser.user_agent, sample.project_id]) {
    expect(text).not.toContain(personal);
  }
});

it('replaces fields it does not know', () => {
  expect(redactSample({ email: 'a@example.test', phone: 5550100 })).toEqual({ email: 'redacted', phone: 1 });
});
