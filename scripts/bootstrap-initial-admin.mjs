import fs from "node:fs";
import crypto from "node:crypto";

async function query(token, accountId, databaseId, body) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  const envelope = await response.json().catch(() => ({}));
  if (!response.ok || envelope.success !== true) {
    const message = Array.isArray(envelope.errors)
      ? envelope.errors.map((item) => item.message).filter(Boolean).join("; ")
      : "";
    throw new Error(`Initial administrator provisioning failed (HTTP ${response.status})${message ? ": " + message : ""}`);
  }
  return envelope.result;
}

function sqlText(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

export async function provisionInitialAdmin() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const workerPressId = process.env.HC_INITIAL_ADMIN_WORDPRESS_ID;
  const email = (process.env.HC_INITIAL_ADMIN_EMAIL || "").trim().toLowerCase();
  const displayName = (process.env.HC_INITIAL_ADMIN_NAME || "").trim().slice(0, 160);\n  const adminPassword = process.env.HC_INITIAL_ADMIN_PASSWORD || "";
  const output = JSON.parse(fs.readFileSync(".hc-self-hosted-setup.json", "utf8"));
  const databaseId = output?.d1?.id;

  if (!token || !accountId || !databaseId) throw new Error("Cloudflare D1 details are missing for initial administrator provisioning.");
  if (!/^\d{1,20}$/.test(workerPressId || "")) throw new Error("The WordPress administrator ID is invalid.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("The WordPress administrator email is invalid.");
  if (displayName.length < 2) throw new Error("The WordPress administrator name is invalid.");\n  if (adminPassword && (adminPassword.length < 12 || adminPassword.length > 128 || !/[a-z]/.test(adminPassword) || !/[A-Z]/.test(adminPassword) || !/[0-9]/.test(adminPassword))) {\n    throw new Error("HC_INITIAL_ADMIN_PASSWORD must be 12–128 characters and include uppercase, lowercase and a number.");\n  }

  const issuer = `wordpress:${new URL(process.env.HC_WORDPRESS_URL).hostname.toLowerCase()}`;
  const identityResult = await query(token, accountId, databaseId, {
    sql: "SELECT p.principal_id,p.status,p.principal_type FROM support_principals p " +
      "JOIN external_identities x ON x.principal_id=p.principal_id " +
      "WHERE x.provider='wordpress' AND x.external_subject=" + sqlText(workerPressId) + " LIMIT 1",
  });
  const existing = identityResult?.[0]?.results?.[0] ?? null;
  if (existing && existing.status !== "active") {
    throw new Error("The WordPress setup administrator is already linked to a suspended or inactive HelpCenter account. Restore that account before rerunning setup.");
  }

  const principalId = existing?.principal_id || crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const statements = [];
  if (existing) {
    statements.push({
      sql: "UPDATE support_principals SET principal_type='admin',display_name=" +
        sqlText(displayName) + ",email_normalized=" + sqlText(email) +
        ",updated_at=" + sqlText(createdAt) + " WHERE principal_id=" + sqlText(principalId),
    });
  } else {
    statements.push({
      sql: "INSERT INTO support_principals " +
        "(principal_id,principal_type,status,display_name,email_normalized,created_at,updated_at) VALUES (" +
        [principalId, "admin", "active", displayName, email, createdAt, createdAt].map(sqlText).join(",") + ")",
    });
    statements.push({
      sql: "INSERT INTO external_identities (identity_id,principal_id,provider,external_subject,created_at) VALUES (" +
        [crypto.randomUUID(), principalId, "wordpress", workerPressId, createdAt].map(sqlText).join(",") + ")",
    });
  }

  const roleResult = await query(token, accountId, databaseId, {
    sql: "SELECT assignment_id FROM principal_roles WHERE principal_id=" + sqlText(principalId) +
      " AND role='admin' AND revoked_at IS NULL LIMIT 1",
  });
  const hasAdminRole = Boolean(roleResult?.[0]?.results?.[0]?.assignment_id);
  if (!hasAdminRole) {
    statements.push({
      sql: "INSERT INTO principal_roles (assignment_id,principal_id,role,granted_by_principal_id,granted_at,revoked_at) VALUES (" +
        [crypto.randomUUID(), principalId, "admin", null, createdAt, null]
          .map((value) => value === null ? "NULL" : sqlText(value)).join(",") + ")",
    });
  }

  if (adminPassword) {
    const salt = crypto.randomBytes(16).toString("base64url");
    const passwordHash = crypto.pbkdf2Sync(adminPassword, salt, 310000, 32, "sha256").toString("base64url");
    statements.push({
      sql: "INSERT INTO support_staff_credentials (principal_id,password_salt,password_hash,password_iterations,created_at,updated_at) VALUES (" +
        [principalId,salt,passwordHash,"310000",createdAt,createdAt].map(sqlText).join(",") +
        ") ON CONFLICT(principal_id) DO UPDATE SET password_salt=excluded.password_salt,password_hash=excluded.password_hash,password_iterations=excluded.password_iterations,updated_at=excluded.updated_at",
    });
  }

  const result = await query(token, accountId, databaseId, { batch: statements });
  if (!Array.isArray(result) || result.length !== statements.length || result.some((item) => item.success !== true)) {
    throw new Error("The initial HelpCenter administrator could not be provisioned.");
  }

  const summary = {
    principalId,
    role: "admin",
    created: !existing,
    roleCreated: !hasAdminRole,
    issuer,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `\n### Initial HelpCenter administrator\n\n- Role: admin\n- Principal: ${principalId}\n\nThe WordPress administrator who configured this deployment can now sign in to the admin portal.\n`);
  }
  return summary;
}

if (process.argv[1] && new URL(import.meta.url).pathname === new URL("file://" + process.argv[1]).pathname) {
  provisionInitialAdmin().catch((error) => {
    console.error(error instanceof Error ? error.message : "Initial administrator provisioning failed.");
    process.exitCode = 1;
  });
}
