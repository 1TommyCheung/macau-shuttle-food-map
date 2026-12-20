#!/usr/bin/env node
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

import { createConfigLoader } from './lib/config-loader.mjs';
import { exportMapSnapshot, saveConfig } from './lib/config-writer.mjs';
import { registerExplorerMcp } from './lib/tools.mjs';

function parseCliArgs(argv) {
  const args = {
    config: null,
    http: false,
    port: 3100,
    host: '127.0.0.1',
    readonly: false,
    scope: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config' && argv[i + 1]) args.config = argv[++i];
    else if (a === '--http') args.http = true;
    else if (a === '--readonly') args.readonly = true;
    else if (a === '--scope' && argv[i + 1]) args.scope = argv[++i];
    else if (a === '--port' && argv[i + 1]) args.port = Number(argv[++i]) || 3100;
    else if (a === '--host' && argv[i + 1]) args.host = argv[++i];
  }
  return args;
}

export function createFileSystemConfigStore(loader) {
  return {
    async getConfig() {
      return loader.load();
    },
    async saveConfig(nextCfg) {
      const res = saveConfig(loader.configPath, nextCfg);
      loader.invalidate();
      return res;
    },
    async exportSnapshot(opts, currentCfg) {
      return exportMapSnapshot(loader.configPath, opts, currentCfg);
    },
    async getBlueprint() {
      return loader.loadBlueprint();
    },
    describeStorage() {
      return { mode: 'filesystem', location: loader.configPath };
    },
  };
}

export function buildMcpServer(loader, { readOnly = false, scope = null } = {}) {
  const initialConfig = loader.load();
  const effectiveScope = scope || (readOnly ? 'read' : 'admin');
  const store = createFileSystemConfigStore(loader);
  const server = new McpServer({
    name: 'property-transit-lifestyle-mcp',
    version: '2.0.0',
  });
  registerExplorerMcp(server, store, { scope: effectiveScope, initialConfig });
  return server;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const loader = createConfigLoader(args.config);
  const cfg = loader.load();
  const effectiveScope = args.scope || (args.readonly ? 'read' : 'admin');

  if (args.http) {
    const httpServer = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

      if (url.pathname === '/health') {
        const liveCfg = loader.load();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            property: liveCfg.property.hubName,
            scope: effectiveScope,
            routes: liveCfg.routes.length,
            spots: liveCfg.spots.length,
            plans: (liveCfg.plans || []).length,
          })
        );
        return;
      }

      if (url.pathname === '/mcp') {
        try {
          const mcpServer = buildMcpServer(loader, { scope: effectiveScope });
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
          });
          res.on('close', () => {
            transport.close();
            mcpServer.close();
          });
          await mcpServer.connect(transport);
          await transport.handleRequest(req, res);
        } catch (err) {
          console.error('[MCP HTTP Error]', err);
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: err.message }));
          }
        }
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found. Use POST /mcp or GET /health.' }));
    });

    httpServer.listen(args.port, args.host, () => {
      console.error(
        `[property-transit-lifestyle-mcp] Streamable HTTP listening at http://${args.host}:${args.port}/mcp (config: ${loader.configPath}, scope: ${effectiveScope})`
      );
    });
  } else {
    const server = buildMcpServer(loader, { scope: effectiveScope });
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error(
      `[property-transit-lifestyle-mcp] Stdio server ready for ${cfg.property.hubName} (${cfg.routes.length} routes, ${cfg.spots.length} spots, ${(cfg.plans || []).length} plans, scope: ${effectiveScope})`
    );
  }
}

main().catch((err) => {
  console.error('[MCP Fatal]', err);
  process.exit(1);
});
