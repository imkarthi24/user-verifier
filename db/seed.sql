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

-- Rate limits: Verisoul 250k per 24h. RD has no limit (no row).
-- Confirm the final values (open item in the Detailed Design).
INSERT INTO provider_rate_limits (provider_id, limit_max, window_seconds)
SELECT id, 250000, 86400 FROM providers WHERE code = 'verisoul';

-- Checks: today's rules.
INSERT INTO provider_checks (provider_id, flow, check_type, params, sort_order)
SELECT p.id, c.flow, c.check_type, CAST(c.params AS JSON), c.sort_order
FROM providers p
JOIN (
  SELECT 'research_defender' AS code, 'SURVEY' AS flow, 'DUPLICATE' AS check_type, '{}' AS params, 1 AS sort_order
  UNION ALL SELECT 'research_defender', 'SURVEY', 'SCORE',   '{"direction":"AT_MOST","cap":null}', 2
  UNION ALL SELECT 'research_defender', 'SURVEY', 'COUNTRY', '{"when":"GEO_LOCK_ONLY"}', 3
  UNION ALL SELECT 'verisoul', 'SURVEY',       'SCORE',   '{"direction":"AT_LEAST","cap":75}', 1
  UNION ALL SELECT 'verisoul', 'REGISTRATION', 'VERDICT', '{"allowedFlags":["vpn","location_spoofing"],"requireAllAllowedFlags":true,"requireCountryMatch":true}', 1
) c ON c.code = p.code;

-- Default policies (ZZ). Soft-launch markets get their own rows later.
--   SURVEY requesters:       as today's pilot. RD decides, Verisoul records only.
--   REGISTRATION requesters: Verisoul decides, RD OFF. RD has no REGISTRATION checks,
--                            so RD ENFORCE there would always pass.
--                            CONFIRM with the business before go-live.
INSERT INTO policies (requester_id, country_id, provider_id, mode)
SELECT r.id, c.id, p.id,
       CASE
         WHEN r.flow = 'SURVEY'       AND p.code = 'research_defender' THEN 'ENFORCE'
         WHEN r.flow = 'SURVEY'       AND p.code = 'verisoul'          THEN 'SHADOW'
         WHEN r.flow = 'REGISTRATION' AND p.code = 'verisoul'          THEN 'ENFORCE'
         ELSE 'OFF'
       END
FROM requesters r
CROSS JOIN providers p
JOIN countries c ON c.iso_code = 'ZZ';
