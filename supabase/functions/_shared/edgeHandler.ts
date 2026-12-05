import { buildCorsHeaders, isOriginAllowed } from './cors.ts';
import { EdgeRequestError, mapDatabaseErrorToHttp } from './errors.ts';
import { parseJsonObjectBody, rejectSpoofedActorFields } from './validation.ts';

export interface ServiceRpcCaller {
  callServiceRpc: (
    rpcName: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
}

export interface EdgeHandlerDependencies {
  getAllowedOrigins?: () => string | undefined;
  authenticateUser: (authorizationHeader: string | null) => Promise<{ userId: string } | null>;
  callServiceRpc?: (
    rpcName: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
  createServiceCaller?: () => ServiceRpcCaller;
}

export interface RpcHandlerConfig {
  rpcName: string;
  buildRpcArgs: (body: Record<string, unknown>, verifiedUserId: string) => Record<string, unknown>;
}

function jsonResponse(status: number, payload: unknown, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers,
  });
}

/**
 * Runtime-agnostic Edge Function handler implementing the strict Zero-Trust JWT ->
 * service_role RPC boundary:
 * 1) CORS preflight & POST enforcement,
 * 2) Server-side JWT verification (HTTP 401 on missing/invalid auth),
 * 3) Body parsing + explicit spoofed-actor rejection,
 * 4) Exclusive use of verified `user.id` for `p_actor_auth_id`,
 * 5) Structured JSON error sanitization.
 */
export function createAuthenticatedRpcHandler(
  config: RpcHandlerConfig,
  deps: EdgeHandlerDependencies,
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const requestOrigin = request.headers.get('origin');
    let allowedOrigins: string | undefined;
    try {
      allowedOrigins = deps.getAllowedOrigins?.();
    } catch {
      allowedOrigins = undefined;
    }

    const corsHeaders = buildCorsHeaders(requestOrigin, allowedOrigins);

    if (!isOriginAllowed(requestOrigin, allowedOrigins)) {
      return jsonResponse(
        403,
        { error: { code: 'origin_not_allowed', message: 'Request origin is not allowed.' } },
        corsHeaders,
      );
    }

    if (request.method === 'OPTIONS') {
      return new Response('ok', { status: 200, headers: corsHeaders });
    }

    if (request.method !== 'POST') {
      return jsonResponse(
        405,
        { error: { code: 'method_not_allowed', message: 'Method not allowed; use POST.' } },
        corsHeaders,
      );
    }

    try {
      const authHeader = request.headers.get('authorization');
      if (!authHeader || !authHeader.toLowerCase().startsWith('bearer ')) {
        return jsonResponse(
          401,
          { error: { code: 'unauthorized', message: 'Missing Bearer authentication token.' } },
          corsHeaders,
        );
      }

      const verifiedUser = await deps.authenticateUser(authHeader);
      if (!verifiedUser?.userId) {
        return jsonResponse(
          401,
          { error: { code: 'unauthorized', message: 'Invalid or expired authentication token.' } },
          corsHeaders,
        );
      }

      const body = await parseJsonObjectBody(request);
      rejectSpoofedActorFields(body, verifiedUser.userId);

      const rpcArgs = config.buildRpcArgs(body, verifiedUser.userId);
      const caller = deps.createServiceCaller?.();
      const rpcResponse = caller
        ? await caller.callServiceRpc(config.rpcName, rpcArgs)
        : deps.callServiceRpc
          ? await deps.callServiceRpc(config.rpcName, rpcArgs)
          : (() => {
              throw new EdgeRequestError(
                500,
                'server_misconfigured',
                'Service RPC caller is not configured.',
              );
            })();
      const { data, error } = rpcResponse;

      if (error) {
        const mapped = mapDatabaseErrorToHttp(error);
        return jsonResponse(
          mapped.status,
          { error: { code: mapped.code, message: mapped.message } },
          corsHeaders,
        );
      }

      return jsonResponse(200, { data }, corsHeaders);
    } catch (error) {
      if (error instanceof EdgeRequestError) {
        return jsonResponse(
          error.status,
          { error: { code: error.code, message: error.message } },
          corsHeaders,
        );
      }

      return jsonResponse(
        500,
        {
          error: {
            code: 'internal_error',
            message: 'Unable to process request right now.',
          },
        },
        corsHeaders,
      );
    }
  };
}
