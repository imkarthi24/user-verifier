-- =====================================================================
-- VerificationService: seed data v1.0
-- Today's rules as configuration (Detailed Design §7), default policies.
-- Safe to run once on an empty schema. API keys are NOT seeded: create
-- them with "npm run key:create -- <CODE>" so the plain key is never in git.
-- =====================================================================

SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- Markets. ZZ = default policy for any market without its own rows.
-- Add real markets as needed.
INSERT INTO countries (iso_code, name) VALUES
  ('ZZ', 'Default (all markets)'),
  ('US', 'United States'),
  ('IN', 'India'),
  ('GB', 'United Kingdom');

INSERT INTO requesters (code, name, flow) VALUES
  ('TPSWEB',   'TPSWebapp survey',    'SURVEY'),
  ('MDFLSS',   'MDFLSS survey',       'SURVEY'),
  ('TPS_REG',  'TPS registration',    'REGISTRATION'),
  ('MDFL_REG', 'MDFL registration',   'REGISTRATION');

INSERT INTO providers (code, name, timeout_ms, max_retries) VALUES
  ('verisoul',          'Verisoul',          5000, 1),
  ('research_defender', 'Research Defender', 5000, 1);

-- Rate limits: Verisoul allows 250k per 24h in total. We stop at 240k: a retry is a second call, but counts once. RD has no limit (no row).
-- Confirm the final values (open item in the Detailed Design).
INSERT INTO provider_rate_limits (provider_id, limit_max, window_seconds)
SELECT id, 240000, 86400 FROM providers WHERE code = 'verisoul';

-- Default policies (ZZ), with today's rules as their checks. Soft-launch markets get their own rows later.
--   SURVEY requesters:       as today's pilot. RD decides, Verisoul records only.
--   REGISTRATION requesters: Verisoul decides, RD OFF (it has no registration rules).
--                            CONFIRM with the business before go-live.
INSERT INTO policies (requester_id, country_id, provider_id, mode, checks)
SELECT r.id, c.id, p.id, d.mode, CAST(d.checks AS JSON)
FROM (
  SELECT 'SURVEY' AS flow, 'research_defender' AS provider, 'ENFORCE' AS mode, '[
    {"type": "DUPLICATE", "params": {}},
    {"type": "SCORE", "params": {"direction": "AT_MOST", "cap": null}},
    {"type": "COUNTRY", "params": {"when": "GEO_LOCK_ONLY"}}
  ]' AS checks
  UNION ALL SELECT 'SURVEY', 'verisoul', 'SHADOW', '[
    {"type": "VERDICT", "params": {"allowedFlags": ["vpn", "location_spoofing"], "requireAllAllowedFlags": true, "requireCountryMatch": true}}
  ]'
  UNION ALL SELECT 'REGISTRATION', 'verisoul', 'ENFORCE', '[
    {"type": "VERDICT", "params": {"allowedFlags": ["vpn", "location_spoofing"], "requireAllAllowedFlags": true, "requireCountryMatch": true}}
  ]'
  UNION ALL SELECT 'REGISTRATION', 'research_defender', 'OFF', '[]'
) d
JOIN requesters r ON r.flow = d.flow
JOIN providers p ON p.code = d.provider
JOIN countries c ON c.iso_code = 'ZZ';
