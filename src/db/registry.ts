import type { Migration } from "./migrations";

/** Identity and authentication schema; support domain tables await legacy schema reconciliation. */
export const migrations: readonly Migration[] = [
  {
    id: "0001_identity_core",
    statements: [
      `CREATE TABLE support_principals (
        principal_id TEXT PRIMARY KEY NOT NULL,
        principal_type TEXT NOT NULL CHECK (principal_type IN ('customer', 'agent', 'admin', 'service')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended', 'closed')),
        display_name TEXT,
        email_normalized TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_support_principals_type_status ON support_principals (principal_type, status)`,
      `CREATE TABLE external_identities (
        identity_id TEXT PRIMARY KEY NOT NULL,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        provider TEXT NOT NULL CHECK (provider = 'wordpress'),
        external_subject TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (provider, external_subject),
        UNIQUE (provider, principal_id)
      )`,
      `CREATE INDEX idx_external_identities_principal ON external_identities (principal_id)`,
      `CREATE TABLE principal_roles (
        assignment_id TEXT PRIMARY KEY NOT NULL,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        role TEXT NOT NULL CHECK (role IN ('customer', 'agent', 'supervisor', 'admin')),
        granted_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        granted_at TEXT NOT NULL,
        revoked_at TEXT
      )`,
      `CREATE UNIQUE INDEX idx_principal_roles_active_unique
        ON principal_roles (principal_id, role) WHERE revoked_at IS NULL`,
      `CREATE INDEX idx_principal_roles_principal_active ON principal_roles (principal_id, revoked_at)`,
    ],
  },
  {
    id: "0002_auth_sessions",
    statements: [
      `CREATE TABLE wp_assertion_nonces (
        issuer TEXT NOT NULL,
        nonce TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        consumed_at INTEGER NOT NULL,
        PRIMARY KEY (issuer, nonce)
      )`,
      `CREATE INDEX idx_wp_assertion_nonces_expiry ON wp_assertion_nonces (expires_at)`,
      `CREATE TABLE support_sessions (
        session_id TEXT PRIMARY KEY NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        issued_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        last_seen_at INTEGER NOT NULL
      )`,
      `CREATE INDEX idx_support_sessions_principal_active
        ON support_sessions (principal_id, expires_at, revoked_at)`,
      `CREATE INDEX idx_support_sessions_expiry ON support_sessions (expires_at)`,
    ],
  },
];
