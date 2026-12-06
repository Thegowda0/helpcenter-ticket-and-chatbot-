import { HttpError } from "../http/errors";

export const SUPPORT_SESSION_COOKIE = "__Host-hc_session";
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{40,64}$/;

/**
 * Accept bearer tokens for non-browser integrations and a host-only HttpOnly
 * cookie for the first-party Worker portal. Invalid explicit Authorization
 * headers fail closed instead of falling back to a cookie.
 */
export function readSupportSessionToken(request: Request): string {
  const authorization = request.headers.get("authorization");
  if (authorization !== null) {
    const match = /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(authorization);
    if (!match) throw new HttpError(401, "authentication_required", "A valid support session is required.");
    return match[1];
  }

  const cookieHeader = request.headers.get("cookie") ?? "";
  const matches = cookieHeader.split(";").map((part) => part.trim())
    .filter((part) => part.startsWith(SUPPORT_SESSION_COOKIE + "="));
  if (matches.length !== 1) {
    throw new HttpError(401, "authentication_required", "A valid support session is required.");
  }
  const token = matches[0].slice(SUPPORT_SESSION_COOKIE.length + 1);
  if (!SESSION_TOKEN_PATTERN.test(token)) {
    throw new HttpError(401, "authentication_required", "A valid support session is required.");
  }
  return token;
}

export function supportSessionSetCookie(token: string, expiresAt: number, nowSeconds = Math.floor(Date.now() / 1000)): string {
  if (!SESSION_TOKEN_PATTERN.test(token) || !Number.isSafeInteger(expiresAt)) {
    throw new HttpError(500, "invalid_session_cookie", "The support session cookie could not be created.");
  }
  const maxAge = Math.max(0, expiresAt - nowSeconds);
  return `${SUPPORT_SESSION_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}

export function supportSessionClearCookie(): string {
  return `${SUPPORT_SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}
