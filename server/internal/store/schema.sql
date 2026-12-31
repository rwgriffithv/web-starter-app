CREATE TABLE IF NOT EXISTS user_roles (
  auth_sub TEXT PRIMARY KEY,
  role TEXT NOT NULL DEFAULT 'guest' CHECK (role IN ('admin', 'guest')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS verified_identities (
  auth_sub TEXT PRIMARY KEY,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS site_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS message_crypto_identities (
  auth_sub TEXT PRIMARY KEY CHECK (
    octet_length(auth_sub) BETWEEN 1 AND 128
    AND auth_sub !~ '[[:space:][:cntrl:]]'
  ),
  public_identity_json TEXT NOT NULL CHECK (
    octet_length(public_identity_json) BETWEEN 1 AND 1024
    AND public_identity_json::jsonb IS NOT NULL
  ),
  fingerprint TEXT NOT NULL CHECK (
    fingerprint ~ '^[0-9a-f]{64}$'
  ),
  suite TEXT NOT NULL CHECK (
    suite IN ('bcs1-x25519-ed25519-aes256gcm-hkdf-sha256')
  ),
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS message_crypto_backups (
  auth_sub TEXT PRIMARY KEY CHECK (
    octet_length(auth_sub) BETWEEN 1 AND 128
    AND auth_sub !~ '[[:space:][:cntrl:]]'
  ),
  identity_fingerprint TEXT NOT NULL CHECK (
    identity_fingerprint ~ '^[0-9a-f]{64}$'
  ),
  suite TEXT NOT NULL CHECK (
    suite IN ('bcs1-x25519-ed25519-aes256gcm-hkdf-sha256')
  ),
  kdf TEXT NOT NULL CHECK (kdf = 'PBKDF2-SHA-256'),
  kdf_iterations INTEGER NOT NULL CHECK (
    kdf_iterations BETWEEN 600000 AND 10000000
  ),
  salt TEXT NOT NULL CHECK (
    octet_length(salt) BETWEEN 22 AND 43
    AND salt !~ '[^A-Za-z0-9_-]'
  ),
  nonce TEXT NOT NULL CHECK (
    octet_length(nonce) = 16
    AND nonce !~ '[^A-Za-z0-9_-]'
  ),
  ciphertext TEXT NOT NULL CHECK (
    octet_length(ciphertext) BETWEEN 1 AND 5464
    AND ciphertext !~ '[^A-Za-z0-9_-]'
  ),
  version INTEGER NOT NULL CHECK (version > 0),
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS message_crypto_group_wraps (
  group_id TEXT NOT NULL CHECK (
    length(group_id) BETWEEN 1 AND 128
    AND group_id !~ '[[:space:][:cntrl:]]'
  ),
  recipient_auth_sub TEXT NOT NULL CHECK (
    octet_length(recipient_auth_sub) BETWEEN 1 AND 128
    AND recipient_auth_sub !~ '[[:space:][:cntrl:]]'
  ),
  suite TEXT NOT NULL CHECK (
    suite IN ('bcs1-x25519-ed25519-aes256gcm-hkdf-sha256')
  ),
  recipient_fingerprint TEXT NOT NULL CHECK (
    recipient_fingerprint ~ '^[0-9a-f]{64}$'
  ),
  ephemeral_public_key TEXT NOT NULL CHECK (
    octet_length(ephemeral_public_key) = 43
    AND ephemeral_public_key !~ '[^A-Za-z0-9_-]'
  ),
  nonce TEXT NOT NULL CHECK (
    octet_length(nonce) = 16
    AND nonce !~ '[^A-Za-z0-9_-]'
  ),
  wrapped_key TEXT NOT NULL CHECK (
    octet_length(wrapped_key) = 64
    AND wrapped_key !~ '[^A-Za-z0-9_-]'
  ),
  created_by_auth_sub TEXT NOT NULL CHECK (
    octet_length(created_by_auth_sub) BETWEEN 1 AND 128
    AND created_by_auth_sub !~ '[[:space:][:cntrl:]]'
  ),
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (group_id, recipient_auth_sub)
);

CREATE TABLE IF NOT EXISTS message_prepared_sends (
  auth_sub TEXT NOT NULL CHECK (
    octet_length(auth_sub) BETWEEN 1 AND 128
    AND auth_sub !~ '[[:space:][:cntrl:]]'
  ),
  route TEXT NOT NULL CHECK (
    length(route) BETWEEN 1 AND 128
    AND route !~ '[[:space:][:cntrl:]]'
  ),
  idempotency_key TEXT NOT NULL CHECK (
    octet_length(idempotency_key) BETWEEN 1 AND 128
    AND idempotency_key !~ '[[:space:][:cntrl:]]'
  ),
  request_hash TEXT NOT NULL CHECK (
    request_hash ~ '^[0-9a-f]{64}$'
  ),
  content_protection TEXT NOT NULL CHECK (
    content_protection IN ('e2ee', 'managed', 'plaintext')
  ),
  content_envelope TEXT NOT NULL CHECK (
    octet_length(content_envelope) BETWEEN 1 AND 174763
    AND content_envelope !~ '[^A-Za-z0-9_-]'
  ),
  notification_path TEXT CHECK (
    notification_path IS NULL
    OR (
      octet_length(notification_path) BETWEEN 1 AND 2048
      AND left(notification_path, 1) = '/'
      AND left(notification_path, 2) <> '//'
      AND strpos(notification_path, chr(92)) = 0
      AND strpos(notification_path, '?') = 0
      AND strpos(notification_path, '#') = 0
      AND notification_path !~ '[[:space:][:cntrl:]]'
    )
  ),
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > created_at),
  PRIMARY KEY (auth_sub, route, idempotency_key)
);

CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  window_end TIMESTAMPTZ NOT NULL,
  count INTEGER NOT NULL CHECK (count > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key)
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_window_end
  ON rate_limit_buckets(window_end);

CREATE TABLE IF NOT EXISTS maintenance_status (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  owner TEXT NOT NULL DEFAULT '',
  run_id TEXT NOT NULL DEFAULT '',
  claim_token TEXT NOT NULL DEFAULT '',
  lease_expires_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  runs BIGINT NOT NULL DEFAULT 0,
  failures BIGINT NOT NULL DEFAULT 0,
  prepared_sends_pruned BIGINT NOT NULL DEFAULT 0,
  rate_limit_buckets_pruned BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_removal_lease (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  owner TEXT NOT NULL DEFAULT '',
  claim_token TEXT NOT NULL DEFAULT '',
  lease_expires_at TIMESTAMPTZ,
  holder_backend_pid INTEGER,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
