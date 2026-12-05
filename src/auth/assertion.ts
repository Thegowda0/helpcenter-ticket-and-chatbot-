import { HttpError } from "../http/errors";
import { normalizeWordPressUserId } from "../identity/types";

export interface WordPressAssertion {
  iss: string;
  aud: string;
  sub: string;
  iat: number;
  exp: number;
  nonce: string;
  email?: string | null;
  email_verified?: boolean;
  name?: string | null;
}

export interface SignedWordPressAssertion {
  payload: string;
  signature: string;
}

const encoder = new TextEncoder();
const MAX_ASSERTION_LIFETIME_SECONDS = 90;
const CLOCK_SKEW_SECONDS = 15;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function unauthorized(): HttpError {
  return new HttpError(401, "invalid_identity_assertion", "The identity assertion is invalid or expired.");
}

function decodeBase64Url(value: string): Uint8Array {
  if (!BASE64URL.test(value) || value.length > 8192) throw unauthorized();
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  try {
    return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  } catch {
    throw unauthorized();
  }
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function verifyWordPressAssertion(
  envelope: SignedWordPressAssertion,
  options: { secret: string; issuer: string; audience: string; nowSeconds?: number },
): Promise<WordPressAssertion> {
  if (!options.secret || options.secret.length < 32 || !options.issuer || !options.audience) {
    throw new HttpError(503, "identity_bridge_not_configured", "The identity bridge is not configured.");
  }
  if (!envelope || typeof envelope.payload !== "string" || typeof envelope.signature !== "string") {
    throw unauthorized();
  }

  const payloadBytes = decodeBase64Url(envelope.payload);
  const signature = decodeBase64Url(envelope.signature);
  if (signature.length !== 32) throw unauthorized();

  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(options.secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  // Copy into a concrete ArrayBuffer to satisfy WebCrypto BufferSource typing across TS lib versions.
  const signatureBuffer = new ArrayBuffer(signature.byteLength);
  new Uint8Array(signatureBuffer).set(signature);
  const valid = await crypto.subtle.verify("HMAC", key, signatureBuffer, encoder.encode(envelope.payload));
  if (!valid) throw unauthorized();

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    throw unauthorized();
  }
  if (!isRecord(parsed)) throw unauthorized();

  const { iss, aud, sub, iat, exp, nonce, email, email_verified, name } = parsed;
  if (
    iss !== options.issuer || aud !== options.audience ||
    typeof iat !== "number" || !Number.isSafeInteger(iat) ||
    typeof exp !== "number" || !Number.isSafeInteger(exp) ||
    typeof nonce !== "string" || !/^[A-Za-z0-9_-]{20,128}$/.test(nonce) ||
    (email !== undefined && email !== null && typeof email !== "string") ||
    (email_verified !== undefined && typeof email_verified !== "boolean") ||
    (name !== undefined && name !== null && typeof name !== "string")
  ) throw unauthorized();

  let subject: string;
  try {
    subject = normalizeWordPressUserId(String(sub));
  } catch {
    throw unauthorized();
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (
    iat > now + CLOCK_SKEW_SECONDS ||
    exp <= now - CLOCK_SKEW_SECONDS ||
    exp <= iat ||
    exp - iat > MAX_ASSERTION_LIFETIME_SECONDS
  ) throw unauthorized();

  return {
    iss, aud, sub: subject, iat, exp, nonce,
    email: typeof email === "string" ? email : null,
    email_verified: email_verified === true,
    name: typeof name === "string" ? name : null,
  };
}

/** Helper for deterministic contract tests and the future WordPress server implementation. */
export async function signWordPressAssertion(
  payload: WordPressAssertion,
  secret: string,
): Promise<SignedWordPressAssertion> {
  const encoded = encodeBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(encoded)));
  return { payload: encoded, signature: encodeBase64Url(signature) };
}
