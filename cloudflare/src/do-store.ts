import { BLUEPRINT_MD } from './generated/blueprint';
import type { AppConfig, Env, SaveMeta } from './types';

const START_MARKER = '// BEGIN APP_CONFIG';
const END_MARKER = '// END APP_CONFIG';

/**
 * Injects live APP_CONFIG between BEGIN/END APP_CONFIG markers of index.html
 * so exported snapshots are 100% standalone offline HTML files.
 */
export function injectConfigIntoHtml(templateHtml: string, cfg: AppConfig): string {
  const startIdx = templateHtml.indexOf(START_MARKER);
  const endIdx = templateHtml.indexOf(END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error('Template HTML is missing APP_CONFIG markers.');
  }
  const startLineStart = templateHtml.lastIndexOf('\n', startIdx) + 1;
  const endLineNewline = templateHtml.indexOf('\n', endIdx);
  const endLineEnd = endLineNewline === -1 ? templateHtml.length : endLineNewline;

  const safeJson = JSON.stringify(cfg, null, 2).replace(/<\/script/gi, '<\\/script');
  const indentedJson = safeJson
    .split('\n')
    .map((line, i) => (i === 0 ? line : `    ${line}`))
    .join('\n');

  const replacement = [
    `    // BEGIN APP_CONFIG — ONLY EDIT THIS OBJECT WHEN REPLICATING FOR A NEW PROPERTY`,
    `    // =========================================================================`,
    `    const APP_CONFIG = ${indentedJson};`,
    `    // =========================================================================`,
    `    // END APP_CONFIG — GENERIC PROPERTY TRANSIT & LIFESTYLE ENGINE BELOW`,
  ].join('\n');

  return templateHtml.slice(0, startLineStart) + replacement + templateHtml.slice(endLineEnd);
}

/**
 * KV-backed cache adapter compatible with mcp/lib/research.mjs (Nominatim, OSRM, YouTube).
 */
export function createKvResearchCache(kv?: KVNamespace) {
  if (!kv) return null;
  return {
    async get(key: string) {
      const raw = await kv.get(`research:${key}`);
      if (!raw) return null;
      return JSON.parse(raw);
    },
    async set(key: string, value: unknown, ttlSec = 86400) {
      await kv.put(`research:${key}`, JSON.stringify(value), {
        expirationTtl: Math.max(60, Math.round(ttlSec)),
      });
    },
  };
}

/**
 * ConfigStore adapter backed by Cloudflare PropertyHubDO (SQLite + WebSockets) and R2 snapshots.
 */
export function createDurableObjectConfigStore(env: Env, slug: string, origin: string) {
  const stub = env.PROPERTY_HUB.get(env.PROPERTY_HUB.idFromName(slug));

  return {
    async getConfig(): Promise<AppConfig> {
      const resp = await stub.fetch(`https://do.internal/config?slug=${encodeURIComponent(slug)}`);
      if (!resp.ok) {
        throw new Error(`PropertyHubDO getConfig failed: HTTP ${resp.status}`);
      }
      return (await resp.json()) as AppConfig;
    },

    async saveConfig(nextCfg: AppConfig, meta: SaveMeta) {
      const resp = await stub.fetch(`https://do.internal/save?slug=${encodeURIComponent(slug)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: nextCfg, meta }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error((data as { error?: string }).error || `DO save failed: HTTP ${resp.status}`);
      }
      return data;
    },

    async exportSnapshot(
      { filename, format = 'html' }: { filename?: string; format?: 'html' | 'json' },
      currentCfg: AppConfig
    ) {
      if (!env.SNAPSHOTS_R2) {
        throw new Error('SNAPSHOTS_R2 bucket is not bound.');
      }

      const ext = format === 'json' ? '.json' : '.html';
      const safeSlug = String(
        filename || `${slug}-${new Date().toISOString().slice(0, 10)}`
      )
        .replace(/[^a-zA-Z0-9._-]/g, '-')
        .replace(/^\.+/, '');
      const finalName = safeSlug.endsWith(ext) ? safeSlug : `${safeSlug}${ext}`;
      const r2Key = `snapshots/${slug}/${finalName}`;

      let body: string;
      let contentType: string;

      if (format === 'json') {
        body = JSON.stringify(currentCfg, null, 2) + '\n';
        contentType = 'application/json; charset=utf-8';
      } else {
        const assetResp = await env.ASSETS.fetch(new Request('https://assets.local/index.html'));
        if (!assetResp.ok) {
          throw new Error(`Failed to fetch HTML template from ASSETS: HTTP ${assetResp.status}`);
        }
        const templateHtml = await assetResp.text();
        body = injectConfigIntoHtml(templateHtml, currentCfg);
        contentType = 'text/html; charset=utf-8';
      }

      await env.SNAPSHOTS_R2.put(r2Key, body, {
        httpMetadata: { contentType },
      });

      return {
        storage: 'cloudflare-r2',
        r2Key,
        downloadUrl: `${origin}/media/${r2Key}`,
        format,
        bytes: new TextEncoder().encode(body).byteLength,
        spotCount: currentCfg.spots.length,
        planCount: (currentCfg.plans || []).length,
      };
    },

    async listRevisions(limit = 15) {
      const resp = await stub.fetch(
        `https://do.internal/revisions?slug=${encodeURIComponent(slug)}&limit=${limit}`
      );
      const data = (await resp.json()) as { revisions: unknown[] };
      return data.revisions || [];
    },

    async restoreRevision(rev: number) {
      const resp = await stub.fetch(
        `https://do.internal/restore?slug=${encodeURIComponent(slug)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rev }),
        }
      );
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(
          (data as { error?: string }).error || `DO restore failed: HTTP ${resp.status}`
        );
      }
      return data;
    },

    async getBlueprint() {
      return BLUEPRINT_MD;
    },

    describeStorage() {
      return { mode: 'cloudflare-do', location: `PropertyHubDO(${slug})` };
    },
  };
}
