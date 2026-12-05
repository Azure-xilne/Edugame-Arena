export function parseAllowedOrigins(allowedOriginsEnv?: string): string[] {
  return (allowedOriginsEnv ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function isOriginAllowed(requestOrigin: string | null, allowedOriginsEnv?: string): boolean {
  const configured = parseAllowedOrigins(allowedOriginsEnv);
  if (configured.length === 0 || !requestOrigin) {
    return true;
  }
  return configured.includes(requestOrigin);
}

export function resolveCorsOrigin(
  requestOrigin: string | null,
  allowedOriginsEnv?: string,
): string {
  const configured = parseAllowedOrigins(allowedOriginsEnv);

  if (configured.length === 0) {
    return '*';
  }

  if (requestOrigin && configured.includes(requestOrigin)) {
    return requestOrigin;
  }

  return configured[0];
}

export function buildCorsHeaders(
  requestOrigin: string | null,
  allowedOriginsEnv?: string,
): Record<string, string> {
  const origin = resolveCorsOrigin(requestOrigin, allowedOriginsEnv);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json; charset=utf-8',
  };

  if (origin !== '*') {
    headers.Vary = 'Origin';
  }

  return headers;
}
