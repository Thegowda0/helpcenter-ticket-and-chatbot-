export type PrincipalType = "customer" | "agent" | "admin" | "service";
export type PrincipalStatus = "pending" | "active" | "suspended" | "closed";
export type SupportRole = "customer" | "agent" | "supervisor" | "admin";

export interface SupportPrincipal {
  principal_id: string;
  principal_type: PrincipalType;
  status: PrincipalStatus;
  display_name: string | null;
  email_normalized: string | null;
  created_at: string;
  updated_at: string;
}

export interface WordPressIdentity {
  identity_id: string;
  principal_id: string;
  provider: "wordpress";
  external_subject: string;
  created_at: string;
}

export function normalizeWordPressUserId(value: string | number): string {
  const subject = String(value).trim();
  if (!/^[1-9][0-9]{0,17}$/.test(subject)) throw new Error("Invalid WordPress user ID.");
  return subject;
}

export function normalizeEmail(value: string | null | undefined): string | null {
  if (value == null || value.trim() === "") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Invalid email address.");
  }
  return email;
}
