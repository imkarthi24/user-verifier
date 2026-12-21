-- migrate:up
-- =====================================================================
-- VerificationService: initial schema v1.0 (dbmate migration)
-- MySQL 8.0.16+ / InnoDB / utf8mb4. All DATETIMEs are UTC.
-- Design notes: docs/DB-SCHEMA.md. If they disagree, the migrations win.
-- =====================================================================

SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- ---------------------------------------------------------------------
-- A. Admin
-- ---------------------------------------------------------------------

CREATE TABLE users (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name           VARCHAR(100) NOT NULL,
  email          VARCHAR(255) NOT NULL,
  password_hash  VARCHAR(255) NOT NULL,
  role           ENUM('ADMIN','EDITOR','VIEWER') NOT NULL DEFAULT 'VIEWER',
  is_active      BOOLEAN      NOT NULL DEFAULT TRUE,
  last_login_at  DATETIME(3)  NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------
-- B. Configuration (each table has the 4 audit columns)
-- ---------------------------------------------------------------------

CREATE TABLE countries (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  iso_code    CHAR(2)      NOT NULL COMMENT 'ISO-3166 alpha-2; ZZ = default for all markets',
  name        VARCHAR(100) NOT NULL,
  is_active   BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by  INT UNSIGNED NULL,
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by  INT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_countries_iso_code (iso_code),
  CONSTRAINT fk_countries_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT fk_countries_updated_by FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE requesters (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code             VARCHAR(32)  NOT NULL COMMENT 'e.g. TPSWEB, MDFLSS, TPS_REG, MDFL_REG',
  name             VARCHAR(100) NOT NULL,
  description      TEXT         NULL,
  flow             ENUM('SURVEY','REGISTRATION') NOT NULL COMMENT 'Selects which provider_checks apply',
  allowed_origins  JSON         NULL COMMENT 'CORS origins for /client/config',
  is_active        BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by       INT UNSIGNED NULL,
  updated_at       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by       INT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_requesters_code (code),
  CONSTRAINT fk_requesters_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT fk_requesters_updated_by FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE requester_api_keys (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  requester_id  INT UNSIGNED NOT NULL,
  key_prefix    CHAR(8)      NOT NULL COMMENT 'First 8 chars of the key, for logs/support',
  key_hash      CHAR(64)     NOT NULL COMMENT 'SHA-256 hex of the full key; plain key never stored',
  is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
  expires_at    DATETIME(3)  NULL,
  last_used_at  DATETIME(3)  NULL,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by    INT UNSIGNED NULL,
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by    INT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_requester_api_keys_key_hash (key_hash),
  KEY ix_requester_api_keys_requester (requester_id),
  CONSTRAINT fk_requester_api_keys_requester  FOREIGN KEY (requester_id) REFERENCES requesters (id),
  CONSTRAINT fk_requester_api_keys_created_by FOREIGN KEY (created_by)   REFERENCES users (id),
  CONSTRAINT fk_requester_api_keys_updated_by FOREIGN KEY (updated_by)   REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE providers (
  id           INT UNSIGNED     NOT NULL AUTO_INCREMENT,
  code         VARCHAR(32)      NOT NULL COMMENT 'Must match the adapter key in the code registry',
  name         VARCHAR(100)     NOT NULL,
  timeout_ms   INT UNSIGNED     NOT NULL DEFAULT 5000,
  max_retries  TINYINT UNSIGNED NOT NULL DEFAULT 1,
  on_error     ENUM('VALID','INVALID') NOT NULL DEFAULT 'VALID' COMMENT 'VALID = fail-open',
  is_active    BOOLEAN          NOT NULL DEFAULT TRUE COMMENT 'FALSE = disabled everywhere, whatever the policy says',
  created_at   DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by   INT UNSIGNED     NULL,
  updated_at   DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by   INT UNSIGNED     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_providers_code (code),
  CONSTRAINT fk_providers_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT fk_providers_updated_by FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE provider_rate_limits (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  provider_id      INT UNSIGNED NOT NULL,
  limit_max        INT UNSIGNED NOT NULL,
  window_seconds   INT UNSIGNED NOT NULL,
  on_limit_action  ENUM('SKIP') NOT NULL DEFAULT 'SKIP',
  is_active        BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by       INT UNSIGNED NULL,
  updated_at       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by       INT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY ix_provider_rate_limits_provider (provider_id, is_active),
  CONSTRAINT chk_provider_rate_limits_positive CHECK (limit_max > 0 AND window_seconds > 0),
  CONSTRAINT fk_provider_rate_limits_provider   FOREIGN KEY (provider_id) REFERENCES providers (id),
  CONSTRAINT fk_provider_rate_limits_created_by FOREIGN KEY (created_by)  REFERENCES users (id),
  CONSTRAINT fk_provider_rate_limits_updated_by FOREIGN KEY (updated_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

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

CREATE TABLE policies (
  id                   INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  requester_id         INT UNSIGNED  NOT NULL,
  country_id           INT UNSIGNED  NOT NULL COMMENT 'ZZ row = default for this requester',
  provider_id          INT UNSIGNED  NOT NULL,
  mode                 ENUM('ENFORCE','SHADOW','OFF') NOT NULL,
  score_threshold_cap  DECIMAL(5,2)  NULL COMMENT 'Overrides the SCORE check cap in this market',
  version              INT UNSIGNED  NOT NULL DEFAULT 1 COMMENT '+1 on every change',
  created_at           DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by           INT UNSIGNED  NULL,
  updated_at           DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by           INT UNSIGNED  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_policies_requester_country_provider (requester_id, country_id, provider_id),
  KEY ix_policies_country (country_id),
  KEY ix_policies_provider (provider_id),
  CONSTRAINT chk_policies_cap CHECK (score_threshold_cap IS NULL OR score_threshold_cap BETWEEN 0 AND 100),
  CONSTRAINT fk_policies_requester  FOREIGN KEY (requester_id) REFERENCES requesters (id),
  CONSTRAINT fk_policies_country    FOREIGN KEY (country_id)   REFERENCES countries (id),
  CONSTRAINT fk_policies_provider   FOREIGN KEY (provider_id)  REFERENCES providers (id),
  CONSTRAINT fk_policies_created_by FOREIGN KEY (created_by)   REFERENCES users (id),
  CONSTRAINT fk_policies_updated_by FOREIGN KEY (updated_by)   REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------
-- C. Runtime state
-- ---------------------------------------------------------------------

CREATE TABLE rate_limit_counters (
  provider_rate_limit_id  INT UNSIGNED NOT NULL,
  window_start            DATETIME     NOT NULL COMMENT 'Clock-aligned: floor(now / window_seconds) * window_seconds',
  request_count           INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at              DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (provider_rate_limit_id, window_start),
  CONSTRAINT fk_rate_limit_counters_limit FOREIGN KEY (provider_rate_limit_id) REFERENCES provider_rate_limits (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------
-- D. Transactional (high volume)
-- ---------------------------------------------------------------------

CREATE TABLE verification_requests (
  id                  BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  public_id           CHAR(26)         NOT NULL COMMENT 'ULID; returned to callers as verificationId',
  requester_id        INT UNSIGNED     NOT NULL,
  flow                ENUM('SURVEY','REGISTRATION') NOT NULL,
  platform            ENUM('WEB','MOBILE_WEB','APP') NOT NULL DEFAULT 'WEB',
  country_id          INT UNSIGNED     NOT NULL COMMENT 'Market sent by the caller',
  project_id          INT UNSIGNED     NULL,
  campaign_id         INT UNSIGNED     NULL,
  respondent_id       VARCHAR(64)      NULL,
  request_type        VARCHAR(32)      NULL,
  dfp_score           DECIMAL(5,2)     NULL,
  expected_country    CHAR(2)          NULL,
  geo_lock            BOOLEAN          NOT NULL DEFAULT FALSE,
  ip_address          VARCHAR(45)      NULL,
  user_agent          VARCHAR(512)     NULL,
  client_retry_count  TINYINT UNSIGNED NOT NULL DEFAULT 0,
  decision            ENUM('VALID','INVALID') NOT NULL,
  reasons             JSON             NULL,
  resolved_country    CHAR(2)          NULL,
  policy_snapshot     JSON             NOT NULL COMMENT '[{provider, mode, version}] used for this decision',
  latency_ms          INT UNSIGNED     NOT NULL,
  created_at          DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_verification_requests_public_id (public_id),
  KEY ix_verification_requests_requester_created (requester_id, created_at),
  KEY ix_verification_requests_project_respondent (project_id, respondent_id),
  KEY ix_verification_requests_created (created_at),
  KEY ix_verification_requests_country (country_id),
  CONSTRAINT chk_verification_requests_dfp CHECK (dfp_score IS NULL OR dfp_score BETWEEN 0 AND 100),
  CONSTRAINT fk_verification_requests_requester FOREIGN KEY (requester_id) REFERENCES requesters (id),
  CONSTRAINT fk_verification_requests_country   FOREIGN KEY (country_id)   REFERENCES countries (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE provider_results (
  id                  BIGINT UNSIGNED   NOT NULL AUTO_INCREMENT,
  request_id          BIGINT UNSIGNED   NOT NULL,
  provider_id         INT UNSIGNED      NOT NULL,
  mode                ENUM('ENFORCE','SHADOW') NOT NULL COMMENT 'Mode at the time of the call',
  status              ENUM('OK','ERROR','TIMEOUT','SKIPPED') NOT NULL,
  skip_reason         ENUM('RATE_LIMITED','NO_TOKEN','CIRCUIT_OPEN') NULL,
  provider_reference  VARCHAR(128)      NULL COMMENT 'Vendor session/request id, for their dashboard',
  score               DECIMAL(5,2)      NULL COMMENT 'Normalized 0-100',
  threshold_used      DECIMAL(5,2)      NULL,
  country             CHAR(2)           NULL COMMENT 'NULL = unknown/WW',
  is_duplicate        BOOLEAN           NULL COMMENT 'NULL = provider did not say',
  verdict             ENUM('REAL','FAKE') NULL,
  flags               JSON              NULL,
  check_results       JSON              NULL,
  decision            ENUM('VALID','INVALID') NOT NULL,
  http_status         SMALLINT UNSIGNED NULL,
  attempt_count       TINYINT UNSIGNED  NOT NULL DEFAULT 0 COMMENT '0 when skipped; 1 + retries otherwise',
  error_message       VARCHAR(500)      NULL,
  latency_ms          INT UNSIGNED      NULL,
  created_at          DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_provider_results_request_provider (request_id, provider_id),
  KEY ix_provider_results_provider_created (provider_id, created_at),
  CONSTRAINT chk_provider_results_score CHECK (score IS NULL OR score BETWEEN 0 AND 100),
  CONSTRAINT chk_provider_results_skip  CHECK ((status = 'SKIPPED') = (skip_reason IS NOT NULL)),
  CONSTRAINT fk_provider_results_request  FOREIGN KEY (request_id)  REFERENCES verification_requests (id),
  CONSTRAINT fk_provider_results_provider FOREIGN KEY (provider_id) REFERENCES providers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE provider_raw_responses (
  provider_result_id  BIGINT UNSIGNED NOT NULL,
  request_payload     JSON            NULL COMMENT 'What we sent, secrets stripped',
  response_payload    JSON            NULL COMMENT 'What the vendor returned',
  created_at          DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (provider_result_id),
  KEY ix_provider_raw_responses_created (created_at),
  CONSTRAINT fk_provider_raw_responses_result FOREIGN KEY (provider_result_id) REFERENCES provider_results (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- migrate:down
DROP TABLE IF EXISTS provider_raw_responses, provider_results, verification_requests, rate_limit_counters,
  policies, provider_checks, provider_rate_limits, providers, requester_api_keys, requesters, countries, users;
