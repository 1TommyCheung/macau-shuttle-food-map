import type { Env, McpScope } from './types';

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get('Authorization') || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  const url = new URL(request.url);
  const queryToken = url.searchParams.get('token');
  return queryToken ? queryToken.trim() : null;
}

/**
 * Resolves the caller's MCP permission scope ('read' | 'plan' | 'admin') for a property slug.
 * Checks Worker secrets first, then D1 hashed tokens (mcp_tokens), then optional unauthenticated read fallback.
 */
export async function resolveMcpScope(
  request: Request,
  env: Env,
  propertySlug: string
): Promise<{ scope: McpScope | null; reason?: string }> {
  const token = extractBearerToken(request);

  if (token) {
    if (env.MCP_ADMIN_TOKEN && constantTimeEqual(token, env.MCP_ADMIN_TOKEN)) {
      return { scope: 'admin' };
    }
    if (env.MCP_PLAN_TOKEN && constantTimeEqual(token, env.MCP_PLAN_TOKEN)) {
      return { scope: 'plan' };
    }
    if (env.MCP_READ_TOKEN && constantTimeEqual(token, env.MCP_READ_TOKEN)) {
      return { scope: 'read' };
    }

    // Check D1 hashed tokens if REGISTRY_DB is configured and migrated
    if (env.REGISTRY_DB) {
      try {
        const hash = await sha256Hex(token);
        const row = await env.REGISTRY_DB.prepare(
          `SELECT scope, property_slug FROM mcp_tokens
           WHERE token_hash = ?1 AND revoked = 0
           AND (property_slug = '*' OR property_slug = ?2)
           LIMIT 1`
        )
          .bind(hash, propertySlug)
          .first<{ scope: McpScope; property_slug: string }>();
        if (row && (row.scope === 'read' || row.scope === 'plan' || row.scope === 'admin')) {
          return { scope: row.scope };
        }
      } catch {
        // Ignore missing table in fresh local dev before migration
      }
    }

    return { scope: null, reason: 'Invalid or revoked Bearer token.' };
  }

  // No token provided: allow read-only scope if explicitly enabled
  if ((env.ALLOW_UNAUTH_READ_MCP || '').toLowerCase() === 'true') {
    return { scope: 'read' };
  }

  return {
    scope: null,
    reason: 'Missing Authorization: Bearer <token> header.',
  };
}
