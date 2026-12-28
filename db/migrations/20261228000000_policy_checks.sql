-- Checks move from provider_checks (shared per provider and flow) into each policy.
-- Replaces provider_checks and policies.score_threshold_cap.

-- migrate:up
ALTER TABLE policies ADD COLUMN checks JSON NULL AFTER mode;

-- Every policy gets a copy of the checks it runs today, so behaviour doesn't change:
--   * its own score cap, if set, becomes the cap of its SCORE check
--   * VERDICT checks seeded before requireAllAllowedFlags existed get it (today's rule; the code rejects them without it)
-- GROUP_CONCAT, because JSON_ARRAYAGG doesn't guarantee the order.
SET SESSION group_concat_max_len = 1000000;
UPDATE policies pol
  JOIN requesters r ON r.id = pol.requester_id
   SET pol.checks = COALESCE((
         SELECT CAST(CONCAT('[', GROUP_CONCAT(
                  JSON_OBJECT('type', pc.check_type, 'params',
                    CASE
                      WHEN pc.check_type = 'SCORE' AND pol.score_threshold_cap IS NOT NULL
                        THEN JSON_SET(pc.params, '$.cap', pol.score_threshold_cap)
                      WHEN pc.check_type = 'VERDICT'
                        THEN JSON_INSERT(pc.params, '$.requireAllAllowedFlags', TRUE)
                      ELSE COALESCE(pc.params, JSON_OBJECT())
                    END)
                  ORDER BY pc.sort_order, pc.id SEPARATOR ','), ']') AS JSON)
           FROM provider_checks pc
          WHERE pc.provider_id = pol.provider_id AND pc.flow = r.flow AND pc.is_active = TRUE
       ), JSON_ARRAY()),
       pol.updated_at = pol.updated_at;

-- An active policy without checks would pass everyone, so it isn't allowed. If this statement fails,
-- set those policies to OFF or give them checks, then continue from here. Nothing has been dropped yet.
ALTER TABLE policies
  MODIFY COLUMN checks JSON NOT NULL COMMENT '[{"type","params"}], run in this order; validated by zod at load',
  ADD CONSTRAINT chk_policies_checks CHECK (JSON_TYPE(checks) = 'ARRAY' AND (mode = 'OFF' OR JSON_LENGTH(checks) > 0));

ALTER TABLE policies DROP CHECK chk_policies_cap, DROP COLUMN score_threshold_cap;
DROP TABLE provider_checks;
ALTER TABLE requesters
  MODIFY COLUMN flow ENUM('SURVEY','REGISTRATION') NOT NULL COMMENT 'What this requester verifies; one flow per requester';

-- migrate:down
-- Restores the structure only. provider_checks comes back EMPTY and must be filled by hand before the
-- old code runs: per-policy checks can't be turned back into shared ones, and with no checks everyone passes.
CREATE TABLE provider_checks (
  id           INT UNSIGNED     NOT NULL AUTO_INCREMENT,
  provider_id  INT UNSIGNED     NOT NULL,
  flow         ENUM('SURVEY','REGISTRATION') NOT NULL,
  check_type   ENUM('SCORE','COUNTRY','DUPLICATE','VERDICT') NOT NULL,
  params       JSON             NULL COMMENT 'Shape depends on check_type; validated by zod at load',
  sort_order   TINYINT UNSIGNED NOT NULL DEFAULT 0,
  is_active    BOOLEAN          NOT NULL DEFAULT TRUE,
  created_at   DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by   INT UNSIGNED     NULL,
  updated_at   DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by   INT UNSIGNED     NULL,
  PRIMARY KEY (id),
  KEY ix_provider_checks_lookup (provider_id, flow, is_active),
  CONSTRAINT fk_provider_checks_provider   FOREIGN KEY (provider_id) REFERENCES providers (id),
  CONSTRAINT fk_provider_checks_created_by FOREIGN KEY (created_by)  REFERENCES users (id),
  CONSTRAINT fk_provider_checks_updated_by FOREIGN KEY (updated_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE policies
  DROP CHECK chk_policies_checks,
  DROP COLUMN checks,
  ADD COLUMN score_threshold_cap DECIMAL(5,2) NULL COMMENT 'Overrides the SCORE check cap in this market' AFTER mode,
  ADD CONSTRAINT chk_policies_cap CHECK (score_threshold_cap IS NULL OR score_threshold_cap BETWEEN 0 AND 100);
ALTER TABLE requesters
  MODIFY COLUMN flow ENUM('SURVEY','REGISTRATION') NOT NULL COMMENT 'Selects which provider_checks apply';
