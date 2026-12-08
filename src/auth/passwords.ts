import { HttpError } from "../http/errors";

const ITERATIONS = 310_000;
const KEY_LENGTH = 256;
const encoder = new TextEncoder();

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replaceAll("+", "-").replaceAll("/", "_");
}

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function validateStaffPassword(password: unknown): asserts password is string {
  if (typeof password !== "string" || password.length < 12 || password.length > 128 ||
      !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    throw new HttpError(400, "staff_password_policy", "Use 12–128 characters with at least one uppercase letter, lowercase letter and number.");
  }
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const saltBuffer = new ArrayBuffer(salt.byteLength);
  new Uint8Array(saltBuffer).set(salt);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: saltBuffer, iterations }, key, KEY_LENGTH);
  return new Uint8Array(bits);
}

export async function hashStaffPassword(password: string): Promise<{ salt: string; hash: string; iterations: number }> {
  validateStaffPassword(password);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt, ITERATIONS);
  return { salt: encodeBase64Url(salt), hash: encodeBase64Url(hash), iterations: ITERATIONS };
}

export async function verifyStaffPassword(password: string, saltValue: string, hashValue: string, iterations: number): Promise<boolean> {
  if (typeof password !== "string" || password.length > 128 || !Number.isSafeInteger(iterations) ||
      iterations < 100_000 || iterations > 600_000) return false;
  let salt: Uint8Array, expected: Uint8Array;
  try {
    salt = decodeBase64Url(saltValue);
    expected = decodeBase64Url(hashValue);
  } catch { return false; }
  if (salt.length !== 16 || expected.length !== 32) return false;
  const actual = await derive(password, salt, iterations);
  let difference = 0;
  for (let index = 0; index < actual.length; index++) difference |= actual[index] ^ expected[index];
  return difference === 0;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function createSecureToken(): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}
