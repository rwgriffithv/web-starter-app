export const DDL = `
  CREATE TABLE IF NOT EXISTS user_roles (
    auth_sub TEXT PRIMARY KEY,
    role TEXT NOT NULL DEFAULT 'guest' CHECK(role IN ('admin', 'guest')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  ) STRICT;

  CREATE TABLE IF NOT EXISTS verified_identities (
    auth_sub TEXT PRIMARY KEY,
    verified_at TEXT NOT NULL DEFAULT (datetime('now'))
  ) STRICT;

  CREATE TABLE IF NOT EXISTS site_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS message_crypto_identities (
    auth_sub TEXT PRIMARY KEY CHECK(
      length(CAST(auth_sub AS BLOB)) BETWEEN 1 AND 128
      AND auth_sub NOT GLOB '*[[:space:][:cntrl:]]*'
    ),
    public_identity_json TEXT NOT NULL CHECK(
      json_valid(public_identity_json)
      AND length(CAST(public_identity_json AS BLOB)) BETWEEN 1 AND 1024
    ),
    fingerprint TEXT NOT NULL CHECK(
      length(fingerprint) = 64
      AND fingerprint NOT GLOB '*[^0-9a-f]*'
    ),
    suite TEXT NOT NULL CHECK(
      suite IN ('bcs1-x25519-ed25519-aes256gcm-hkdf-sha256')
    ),
    created_at INTEGER NOT NULL CHECK(created_at > 0)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS message_crypto_backups (
    auth_sub TEXT PRIMARY KEY CHECK(
      length(CAST(auth_sub AS BLOB)) BETWEEN 1 AND 128
      AND auth_sub NOT GLOB '*[[:space:][:cntrl:]]*'
    ),
    identity_fingerprint TEXT NOT NULL CHECK(
      length(identity_fingerprint) = 64
      AND identity_fingerprint NOT GLOB '*[^0-9a-f]*'
    ),
    suite TEXT NOT NULL CHECK(
      suite IN ('bcs1-x25519-ed25519-aes256gcm-hkdf-sha256')
    ),
    kdf TEXT NOT NULL CHECK(kdf = 'PBKDF2-SHA-256'),
    kdf_iterations INTEGER NOT NULL CHECK(
      kdf_iterations BETWEEN 600000 AND 10000000
    ),
    salt TEXT NOT NULL CHECK(
      length(salt) BETWEEN 22 AND 43
      AND salt NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
    nonce TEXT NOT NULL CHECK(
      length(nonce) = 16
      AND nonce NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
    ciphertext TEXT NOT NULL CHECK(
      length(ciphertext) BETWEEN 1 AND 5464
      AND ciphertext NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
    version INTEGER NOT NULL CHECK(version > 0),
    updated_at INTEGER NOT NULL CHECK(updated_at > 0)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS message_crypto_group_wraps (
    group_id TEXT NOT NULL CHECK(
      length(group_id) BETWEEN 1 AND 128
      AND group_id NOT GLOB '*[[:space:][:cntrl:]]*'
    ),
    recipient_auth_sub TEXT NOT NULL CHECK(
      length(CAST(recipient_auth_sub AS BLOB)) BETWEEN 1 AND 128
      AND recipient_auth_sub NOT GLOB '*[[:space:][:cntrl:]]*'
    ),
    suite TEXT NOT NULL CHECK(
      suite IN ('bcs1-x25519-ed25519-aes256gcm-hkdf-sha256')
    ),
    recipient_fingerprint TEXT NOT NULL CHECK(
      length(recipient_fingerprint) = 64
      AND recipient_fingerprint NOT GLOB '*[^0-9a-f]*'
    ),
    ephemeral_public_key TEXT NOT NULL CHECK(
      length(ephemeral_public_key) = 43
      AND ephemeral_public_key NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
    nonce TEXT NOT NULL CHECK(
      length(nonce) = 16
      AND nonce NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
    wrapped_key TEXT NOT NULL CHECK(
      length(wrapped_key) = 64
      AND wrapped_key NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
    created_by_auth_sub TEXT NOT NULL CHECK(
      length(CAST(created_by_auth_sub AS BLOB)) BETWEEN 1 AND 128
      AND created_by_auth_sub NOT GLOB '*[[:space:][:cntrl:]]*'
    ),
    created_at INTEGER NOT NULL CHECK(created_at > 0),
    PRIMARY KEY(group_id, recipient_auth_sub)
  ) STRICT;

  CREATE TABLE IF NOT EXISTS message_prepared_sends (
    auth_sub TEXT NOT NULL CHECK(
      length(CAST(auth_sub AS BLOB)) BETWEEN 1 AND 128
      AND auth_sub NOT GLOB '*[[:space:][:cntrl:]]*'
    ),
    route TEXT NOT NULL CHECK(
      length(route) BETWEEN 1 AND 128
      AND route NOT GLOB '*[[:space:][:cntrl:]]*'
    ),
    idempotency_key TEXT NOT NULL CHECK(
      length(CAST(idempotency_key AS BLOB)) BETWEEN 1 AND 128
      AND idempotency_key NOT GLOB '*[[:space:][:cntrl:]]*'
    ),
    request_hash TEXT NOT NULL CHECK(
      length(request_hash) = 64
      AND request_hash NOT GLOB '*[^0-9a-f]*'
    ),
    content_protection TEXT NOT NULL CHECK(
      content_protection IN ('e2ee', 'managed', 'plaintext')
    ),
    content_envelope TEXT NOT NULL CHECK(
      length(content_envelope) BETWEEN 1 AND 174763
      AND content_envelope NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
    notification_path TEXT CHECK(
      notification_path IS NULL
      OR (
        length(CAST(notification_path AS BLOB)) BETWEEN 1 AND 2048
        AND substr(notification_path, 1, 1) = '/'
        AND substr(notification_path, 1, 2) <> '//'
        AND instr(notification_path, char(92)) = 0
        AND instr(notification_path, '?') = 0
        AND instr(notification_path, '#') = 0
        AND notification_path NOT GLOB '*[[:space:][:cntrl:]]*'
      )
    ),
    created_at INTEGER NOT NULL CHECK(created_at > 0),
    expires_at INTEGER NOT NULL CHECK(expires_at > created_at),
    PRIMARY KEY(auth_sub, route, idempotency_key)
  ) STRICT;
`;
