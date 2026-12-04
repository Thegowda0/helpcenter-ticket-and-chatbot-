import { HttpError } from "./errors";

export async function readJson<T>(
  request: Request,
  maxBytes = 64 * 1024,
): Promise<T> {
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new HttpError(415, "unsupported_media_type", "Content-Type must be application/json.");
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new HttpError(413, "payload_too_large", "Request body exceeds the allowed size.");
  }

  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > maxBytes) {
    throw new HttpError(413, "payload_too_large", "Request body exceeds the allowed size.");
  }
  if (!raw.trim()) {
    throw new HttpError(400, "empty_body", "A JSON request body is required.");
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, "invalid_json", "Request body contains invalid JSON.");
  }
}
