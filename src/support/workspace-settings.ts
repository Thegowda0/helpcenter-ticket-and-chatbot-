import { HttpError } from "../http/errors";

export interface WorkspaceSettings {
  organizationName: string;
  supportEmail: string;
  supportWebsite: string;
  timezone: string;
  version: number;
  updatedAt: string | null;
}

const DEFAULTS: WorkspaceSettings = {
  organizationName: "HelpCenter",
  supportEmail: "",
  supportWebsite: "",
  timezone: "UTC",
  version: 0,
  updatedAt: null,
};

function normalizeText(value: unknown, field: string, max: number, required = false): string {
  if (typeof value !== "string") throw new HttpError(400, "invalid_workspace_settings", field + " must be text.");
  const normalized = value.trim();
  if (normalized.length > max || (required && normalized.length < 2)) {
    throw new HttpError(400, "invalid_workspace_settings", field + " must be " + (required ? "between 2 and " : "at most ") + max + " characters.");
  }
  return normalized;
}

function validateWebsite(value: string): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hostname.length < 3) throw new Error("invalid");
    return url.toString().replace(/\/$/, "");
  } catch {
    throw new HttpError(400, "invalid_workspace_website", "Support website must be a valid HTTPS URL.");
  }
}

function validateTimezone(value: string): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format(new Date(0));
    return value;
  } catch {
    throw new HttpError(400, "invalid_workspace_timezone", "Choose a valid IANA time zone, such as Asia/Kolkata.");
  }
}

export async function getWorkspaceSettings(database: D1Database): Promise<WorkspaceSettings> {
  const row = await database.prepare(
    `SELECT organization_name AS organizationName, support_email AS supportEmail,
            support_website AS supportWebsite, timezone, version,
            updated_at AS updatedAt
       FROM support_workspace_settings WHERE setting_id='default' LIMIT 1`,
  ).first<WorkspaceSettings>();
  return row ? { ...row, supportEmail: row.supportEmail ?? "", supportWebsite: row.supportWebsite ?? "" } : { ...DEFAULTS };
}

export async function updateWorkspaceSettings(
  database: D1Database,
  input: { organizationName?: unknown; supportEmail?: unknown; supportWebsite?: unknown; timezone?: unknown; expectedVersion?: unknown; actorPrincipalId: string },
): Promise<WorkspaceSettings> {
  if (!Number.isInteger(input.expectedVersion) || Number(input.expectedVersion) < 0) {
    throw new HttpError(400, "workspace_settings_version_required", "Reload the workspace settings before saving.");
  }
  const organizationName = normalizeText(input.organizationName, "Organization name", 120, true);
  const supportEmail = normalizeText(input.supportEmail, "Support email", 254);
  if (supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail)) {
    throw new HttpError(400, "invalid_workspace_email", "Enter a valid support email address.");
  }
  const supportWebsite = validateWebsite(normalizeText(input.supportWebsite, "Support website", 300));
  const timezone = validateTimezone(normalizeText(input.timezone, "Time zone", 80, true));
  const now = new Date().toISOString();
  const result = await database.prepare(
    `INSERT INTO support_workspace_settings
       (setting_id, organization_name, support_email, support_website, timezone, version, updated_by_principal_id, updated_at)
     VALUES ('default', ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(setting_id) DO UPDATE SET
       organization_name=excluded.organization_name,
       support_email=excluded.support_email,
       support_website=excluded.support_website,
       timezone=excluded.timezone,
       version=support_workspace_settings.version+1,
       updated_by_principal_id=excluded.updated_by_principal_id,
       updated_at=excluded.updated_at
     WHERE support_workspace_settings.version=?`,
  ).bind(organizationName, supportEmail, supportWebsite, timezone, input.actorPrincipalId, now, input.expectedVersion).run();
  if (!result.success) throw new HttpError(503, "workspace_settings_save_failed", "Workspace settings could not be saved.");
  if ((result.meta.changes ?? 0) !== 1) {
    throw new HttpError(409, "workspace_settings_conflict", "Workspace settings changed in another session. Reload and try again.");
  }
  return getWorkspaceSettings(database);
}
