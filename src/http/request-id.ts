const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{8,100}$/;

export function getRequestId(request: Request): string {
  const supplied = request.headers.get("x-request-id");
  if (supplied && REQUEST_ID_PATTERN.test(supplied)) return supplied;
  return crypto.randomUUID();
}
