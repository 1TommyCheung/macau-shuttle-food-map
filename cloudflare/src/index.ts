import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { registerExplorerMcp } from '../../mcp/lib/tools.mjs';

import { resolveMcpScope } from './auth';
import { runScheduledHealthAudit } from './cron';
import {
  createDurableObjectConfigStore,
  createKvResearchCache,
  injectConfigIntoHtml,
} from './do-store';
import { PropertyHubDO } from './property-hub-do';
import type { AppConfig, Env } from './types';

export { PropertyHubDO };

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, Mcp-Session-Id, Last-Event-ID, X-Property-Id',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function parsePropertyRoute(pathname: string, defaultSlug: string, headerSlug: string | null) {
  // Multi-property prefix: /p/:slug or /p/:slug/...
  const multiMatch = pathname.match(/^\/p\/([a-z0-9][a-z0-9-]{0,48})(\/.*)?$/i);
  if (multiMatch) {
    return {
      slug: multiMatch[1].toLowerCase(),
      subPath: multiMatch[2] || '/',
      prefix: `/p/${multiMatch[1].toLowerCase()}`,
    };
  }
  const slug =
    headerSlug && /^[a-z0-9][a-z0-9-]{0,48}$/i.test(headerSlug)
      ? headerSlug.toLowerCase()
      : defaultSlug;
  return { slug, subPath: pathname || '/', prefix: '' };
}

async function getCachedOrLiveConfig(env: Env, slug: string): Promise<AppConfig> {
  if (env.RESEARCH_CACHE) {
    try {
      const cached = await env.RESEARCH_CACHE.get(`cfg:${slug}`);
      if (cached) return JSON.parse(cached) as AppConfig;
    } catch {
      // fall back to DO
    }
  }
  const stub = env.PROPERTY_HUB.get(env.PROPERTY_HUB.idFromName(slug));
  const resp = await stub.fetch(`https://do.internal/config?slug=${encodeURIComponent(slug)}`);
  const cfg = (await resp.json()) as AppConfig;
  if (env.RESEARCH_CACHE) {
    try {
      await env.RESEARCH_CACHE.put(`cfg:${slug}`, JSON.stringify(cfg), { expirationTtl: 3600 });
    } catch {
      // non-fatal
    }
  }
  return cfg;
}

async function renderHydratedPage(
  env: Env,
  slug: string,
  prefix: string
): Promise<Response> {
  const [assetResp, liveConfig] = await Promise.all([
    env.ASSETS.fetch(new Request('https://assets.local/index.html')),
    getCachedOrLiveConfig(env, slug),
  ]);

  if (!assetResp.ok) {
    return new Response('UI shell asset not found. Run npm run sync-assets.', { status: 500 });
  }

  const safeCfgJson = JSON.stringify(liveConfig).replace(/<\/script/gi, '<\\/script');
  const syncMetaJson = JSON.stringify({
    slug,
    wsPath: `${prefix}/ws`,
    apiPath: `${prefix}/api/config`,
  });

  const rewriter = new HTMLRewriter().on('head', {
    element(el) {
      el.append(
        `<script>window.__CLOUDFLARE_HYDRATED_CONFIG__=${safeCfgJson};window.__CLOUDFLARE_SYNC__=${syncMetaJson};</script>`,
        { html: true }
      );
    },
  });

  const transformed = rewriter.transform(assetResp);
  const headers = new Headers(transformed.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(transformed.body, {
    status: transformed.status,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const defaultSlug = env.DEFAULT_PROPERTY_SLUG || 'one-oasis';
    const { slug, subPath, prefix } = parsePropertyRoute(
      url.pathname,
      defaultSlug,
      request.headers.get('X-Property-Id')
    );

    // 1. Liveness health check
    if (url.pathname === '/health') {
      const cfg = await getCachedOrLiveConfig(env, defaultSlug);
      return withCors(
        Response.json({
          status: 'ok',
          runtime: 'cloudflare-workers',
          defaultProperty: defaultSlug,
          hubName: cfg.property.hubName,
          routes: cfg.routes.length,
          spots: cfg.spots.length,
          plans: (cfg.plans || []).length,
        })
      );
    }

    // 2. Serve R2 snapshots & hosted media (/media/<key>)
    if (url.pathname.startsWith('/media/')) {
      if (!env.SNAPSHOTS_R2) {
        return new Response('R2 media storage not configured.', { status: 404 });
      }
      const key = decodeURIComponent(url.pathname.slice('/media/'.length));
      if (!key || key.includes('..')) {
        return new Response('Invalid media key.', { status: 400 });
      }
      const obj = await env.SNAPSHOTS_R2.get(key);
      if (!obj) {
        return new Response('Media object not found.', { status: 404 });
      }
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      headers.set('ETag', obj.httpEtag);
      headers.set('Cache-Control', 'public, max-age=300');
      return new Response(obj.body, { headers });
    }

    // 3. Multi-property admin registration (POST /api/properties)
    if (url.pathname === '/api/properties' && request.method === 'POST') {
      const auth = await resolveMcpScope(request, env, slug);
      if (auth.scope !== 'admin') {
        return withCors(
          Response.json({ error: 'Admin Bearer token required to create a property.' }, { status: 403 })
        );
      }
      const body = (await request.json()) as { slug: string; config: AppConfig };
      if (!body?.slug || !/^[a-z0-9][a-z0-9-]{0,48}$/.test(body.slug) || !body?.config?.property) {
        return withCors(
          Response.json({ error: 'Provide valid lowercase slug and APP_CONFIG object.' }, { status: 400 })
        );
      }
      const stub = env.PROPERTY_HUB.get(env.PROPERTY_HUB.idFromName(body.slug));
      const seedResp = await stub.fetch(
        `https://do.internal/seed?slug=${encodeURIComponent(body.slug)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ config: body.config, actor: 'api:admin' }),
        }
      );
      if (!seedResp.ok) {
        return withCors(seedResp);
      }
      if (env.REGISTRY_DB) {
        try {
          await env.REGISTRY_DB.prepare(
            `INSERT OR REPLACE INTO properties (slug, title, hub_name, is_public, created_at)
             VALUES (?1, ?2, ?3, 1, ?4)`
          )
            .bind(
              body.slug,
              body.config.property.title,
              body.config.property.hubName,
              new Date().toISOString()
            )
            .run();
        } catch {
          // Optional D1 table
        }
      }
      return withCors(
        Response.json({
          created: true,
          slug: body.slug,
          webUrl: `${url.origin}/p/${body.slug}`,
          mcpUrl: `${url.origin}/p/${body.slug}/mcp`,
        })
      );
    }

    // 4. WebSocket live-sync channel -> PropertyHubDO
    if (subPath === '/ws') {
      const stub = env.PROPERTY_HUB.get(env.PROPERTY_HUB.idFromName(slug));
      return stub.fetch(
        new Request(`https://do.internal/ws?slug=${encodeURIComponent(slug)}`, request)
      );
    }

    // 5. Public live APP_CONFIG JSON endpoint
    if (subPath === '/api/config' && request.method === 'GET') {
      const cfg = await getCachedOrLiveConfig(env, slug);
      return withCors(
        Response.json(cfg, {
          headers: { 'Cache-Control': 'no-cache' },
        })
      );
    }

    // 6. On-the-fly standalone offline HTML download
    if (subPath === '/snapshot.html' && request.method === 'GET') {
      const [assetResp, cfg] = await Promise.all([
        env.ASSETS.fetch(new Request('https://assets.local/index.html')),
        getCachedOrLiveConfig(env, slug),
      ]);
      const html = injectConfigIntoHtml(await assetResp.text(), cfg);
      return new Response(html, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Disposition': `attachment; filename="${slug}-explorer.html"`,
        },
      });
    }

    // 7. Remote Streamable HTTP MCP endpoint (/mcp or /p/:slug/mcp)
    if (subPath === '/mcp') {
      const auth = await resolveMcpScope(request, env, slug);
      if (!auth.scope) {
        return withCors(
          Response.json(
            { error: auth.reason || 'Unauthorized' },
            {
              status: 401,
              headers: {
                'WWW-Authenticate': 'Bearer realm="property-transit-explorer-mcp"',
              },
            }
          )
        );
      }

      try {
        const store = createDurableObjectConfigStore(env, slug, url.origin);
        const initialConfig = await store.getConfig();
        const cache = createKvResearchCache(env.RESEARCH_CACHE);

        const mcpServer = new McpServer({
          name: 'property-transit-lifestyle-mcp',
          version: '2.0.0',
        });
        registerExplorerMcp(mcpServer, store, {
          scope: auth.scope,
          cache,
          initialConfig,
        });

        const transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        await mcpServer.connect(transport);
        const mcpResponse = await transport.handleRequest(request);
        return withCors(mcpResponse);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return withCors(Response.json({ error: message }, { status: 500 }));
      }
    }

    // 8. Hydrated Web App shell (/ or /p/:slug or /index.html)
    if (subPath === '/' || subPath === '/index.html') {
      return renderHydratedPage(env, slug, prefix);
    }

    // 9. Fallback to Static Assets
    return env.ASSETS.fetch(request);
  },

  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScheduledHealthAudit(env));
  },
};
