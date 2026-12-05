/* global Deno */
import { buildCorsHeaders, isOriginAllowed } from './cors.ts';
import { createAuthenticatedRpcHandler, type RpcHandlerConfig } from './edgeHandler.ts';
import { EdgeRequestError } from './errors.ts';
import {
  authenticateRequestWithSupabase,
  createServiceRoleRpcCaller,
  readDenoEdgeEnv,
  type RpcCaller,
} from './supabaseClients.ts';

export function serveAuthenticatedRpc(config: RpcHandlerConfig): void {
  Deno.serve(async (request: Request) => {
    const requestOrigin = request.headers.get('origin');
    let allowedOrigins: string | undefined;
    try {
      allowedOrigins = Deno.env.get('EDUGAME_ALLOWED_ORIGINS')?.trim();
    } catch {
      allowedOrigins = undefined;
    }

    if (request.method === 'OPTIONS') {
      const corsHeaders = buildCorsHeaders(requestOrigin, allowedOrigins);
      if (!isOriginAllowed(requestOrigin, allowedOrigins)) {
        return new Response(
          JSON.stringify({
            error: { code: 'origin_not_allowed', message: 'Request origin is not allowed.' },
          }),
          { status: 403, headers: corsHeaders },
        );
      }
      return new Response('ok', {
        status: 200,
        headers: corsHeaders,
      });
    }

    try {
      const env = readDenoEdgeEnv();
      // Construct the privileged service_role client lazily only after JWT auth and validation succeed.
      let serviceCaller: RpcCaller | null = null;
      const handler = createAuthenticatedRpcHandler(config, {
        getAllowedOrigins: () => env.allowedOrigins,
        authenticateUser: (authHeader) => authenticateRequestWithSupabase(env, authHeader),
        createServiceCaller: () => {
          serviceCaller ??= createServiceRoleRpcCaller(env);
          return serviceCaller;
        },
      });
      return await handler(request);
    } catch (error) {
      const corsHeaders = buildCorsHeaders(requestOrigin, allowedOrigins);
      if (error instanceof EdgeRequestError) {
        return new Response(
          JSON.stringify({ error: { code: error.code, message: error.message } }),
          { status: error.status, headers: corsHeaders },
        );
      }
      return new Response(
        JSON.stringify({
          error: {
            code: 'internal_error',
            message: 'Unable to process request right now.',
          },
        }),
        { status: 500, headers: corsHeaders },
      );
    }
  });
}
