/* global Deno */
import { createClient } from 'npm:@supabase/supabase-js@2';
import { EdgeRequestError } from './errors.ts';

export interface EdgeRuntimeEnv {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  allowedOrigins?: string;
}

export interface RpcCaller {
  callServiceRpc: (
    rpcName: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
}

export function readDenoEdgeEnv(): EdgeRuntimeEnv {
  if (typeof Deno === 'undefined' || !Deno?.env) {
    throw new EdgeRequestError(
      500,
      'server_misconfigured',
      'Edge runtime environment unavailable.',
    );
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim() ?? '';
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY')?.trim() ?? '';
  const supabaseServiceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';
  const allowedOrigins = Deno.env.get('EDUGAME_ALLOWED_ORIGINS')?.trim();

  if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey) {
    throw new EdgeRequestError(
      500,
      'server_misconfigured',
      'Required Supabase Edge Function configuration is incomplete.',
    );
  }

  return {
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    allowedOrigins,
  };
}

export async function authenticateRequestWithSupabase(
  env: EdgeRuntimeEnv,
  authorizationHeader: string | null,
): Promise<{ userId: string } | null> {
  if (!authorizationHeader || !authorizationHeader.toLowerCase().startsWith('bearer ')) {
    return null;
  }

  const userClient = createClient(env.supabaseUrl, env.supabaseAnonKey, {
    global: {
      headers: {
        Authorization: authorizationHeader,
      },
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { data, error } = await userClient.auth.getUser();
  if (error || !data?.user?.id) {
    return null;
  }

  return { userId: data.user.id };
}

export function createServiceRoleRpcCaller(env: EdgeRuntimeEnv): RpcCaller {
  const serviceClient = createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return {
    async callServiceRpc(rpcName: string, args: Record<string, unknown>) {
      const { data, error } = await serviceClient.rpc(rpcName, args);
      return {
        data,
        error: error ? { message: error.message, code: error.code } : null,
      };
    },
  };
}
