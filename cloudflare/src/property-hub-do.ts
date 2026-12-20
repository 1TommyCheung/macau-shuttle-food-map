import { DurableObject } from 'cloudflare:workers';
import seedConfig from './generated/seed-config.json';
import type { AppConfig, Env, SaveMeta } from './types';

interface RevisionRow {
  rev: number;
  actor: string;
  action: string;
  summary: string;
  r2_backup_key: string | null;
  created_at: string;
}

/**
 * Authoritative per-property state coordinator using Durable Object SQLite storage
 * and Hibernating WebSockets for real-time <100ms browser live sync.
 */
export class PropertyHubDO extends DurableObject<Env> {
  private initialized = false;

  private ensureSchema(): void {
    if (this.initialized) return;
    const sql = this.ctx.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS routes (
        id TEXT PRIMARY KEY,
        sort_order INTEGER NOT NULL,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS spots (
        id TEXT PRIMARY KEY,
        sort_order INTEGER NOT NULL,
        zone TEXT NOT NULL,
        category TEXT NOT NULL,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS videos (
        video_id TEXT PRIMARY KEY,
        spot_id TEXT,
        sort_order INTEGER NOT NULL,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS plans (
        id TEXT PRIMARY KEY,
        sort_order INTEGER NOT NULL,
        day_of_week TEXT,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS revisions (
        rev INTEGER PRIMARY KEY AUTOINCREMENT,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        summary TEXT NOT NULL,
        r2_backup_key TEXT,
        created_at TEXT NOT NULL
      );
    `);

    const countRow = sql.exec(`SELECT COUNT(*) AS cnt FROM meta`).one() as { cnt: number };
    if (Number(countRow.cnt) === 0) {
      this.writeConfigToSql(seedConfig as unknown as AppConfig, {
        actor: 'system',
        action: 'seed',
        summary: 'Initial seed from index.html APP_CONFIG',
      }, null);
    }
    this.initialized = true;
  }

  private writeConfigToSql(
    cfg: AppConfig,
    meta: SaveMeta,
    backupKey: string | null
  ): number {
    const sql = this.ctx.storage.sql;
    const nowIso = new Date().toISOString();
    let newRev = 0;

    this.ctx.storage.transactionSync(() => {
      const metaEntries: Array<[string, unknown]> = [
        ['property', cfg.property],
        ['locale', cfg.locale],
        ['ui', cfg.ui || {}],
        ['map', cfg.map || {}],
        ['zones', cfg.zones || []],
      ];
      for (const [k, v] of metaEntries) {
        sql.exec(
          `INSERT INTO meta (key, json, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
          k,
          JSON.stringify(v),
          nowIso
        );
      }

      sql.exec(`DELETE FROM routes`);
      (cfg.routes || []).forEach((r, idx) => {
        sql.exec(
          `INSERT INTO routes (id, sort_order, json, updated_at) VALUES (?, ?, ?, ?)`,
          r.id,
          idx,
          JSON.stringify(r),
          nowIso
        );
      });

      sql.exec(`DELETE FROM spots`);
      (cfg.spots || []).forEach((s, idx) => {
        sql.exec(
          `INSERT INTO spots (id, sort_order, zone, category, json, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
          s.id,
          idx,
          s.zone || 'ALL',
          s.category || 'dining',
          JSON.stringify(s),
          nowIso
        );
      });

      sql.exec(`DELETE FROM videos`);
      (cfg.videos || []).forEach((v, idx) => {
        sql.exec(
          `INSERT INTO videos (video_id, spot_id, sort_order, json, updated_at) VALUES (?, ?, ?, ?, ?)`,
          v.videoId,
          v.spotId || null,
          idx,
          JSON.stringify(v),
          nowIso
        );
      });

      sql.exec(`DELETE FROM plans`);
      (cfg.plans || []).forEach((p, idx) => {
        sql.exec(
          `INSERT INTO plans (id, sort_order, day_of_week, json, updated_at) VALUES (?, ?, ?, ?, ?)`,
          p.id,
          idx,
          p.dayOfWeek || null,
          JSON.stringify(p),
          nowIso
        );
      });

      sql.exec(
        `INSERT INTO revisions (actor, action, summary, r2_backup_key, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        meta.actor || 'mcp',
        meta.action || 'save_config',
        meta.summary || 'Updated map configuration',
        backupKey,
        nowIso
      );

      const revRow = sql.exec(`SELECT last_insert_rowid() AS rev`).one() as { rev: number };
      newRev = Number(revRow.rev);
    });

    return newRev;
  }

  private readConfigFromSql(): AppConfig {
    this.ensureSchema();
    const sql = this.ctx.storage.sql;

    const metaMap: Record<string, unknown> = {};
    for (const row of sql.exec(`SELECT key, json FROM meta`)) {
      metaMap[String(row.key)] = JSON.parse(String(row.json));
    }

    const routes = [...sql.exec(`SELECT json FROM routes ORDER BY sort_order ASC`)].map((r) =>
      JSON.parse(String(r.json))
    );
    const spots = [...sql.exec(`SELECT json FROM spots ORDER BY sort_order ASC`)].map((r) =>
      JSON.parse(String(r.json))
    );
    const videos = [...sql.exec(`SELECT json FROM videos ORDER BY sort_order ASC`)].map((r) =>
      JSON.parse(String(r.json))
    );
    const plans = [...sql.exec(`SELECT json FROM plans ORDER BY sort_order ASC`)].map((r) =>
      JSON.parse(String(r.json))
    );

    return {
      property: metaMap.property as AppConfig['property'],
      locale: metaMap.locale as AppConfig['locale'],
      ui: (metaMap.ui || {}) as Record<string, unknown>,
      map: (metaMap.map || {}) as Record<string, unknown>,
      zones: (metaMap.zones || []) as AppConfig['zones'],
      routes,
      spots,
      videos,
      plans,
    };
  }

  private broadcastUpdate(payload: Record<string, unknown>): number {
    const serialized = JSON.stringify(payload);
    const sockets = this.ctx.getWebSockets();
    let delivered = 0;
    for (const ws of sockets) {
      try {
        ws.send(serialized);
        delivered++;
      } catch {
        // Closed socket will be cleaned up automatically
      }
    }
    return delivered;
  }

  private async updateKvCache(slug: string, cfg: AppConfig): Promise<void> {
    if (!this.env.RESEARCH_CACHE) return;
    try {
      await this.env.RESEARCH_CACHE.put(`cfg:${slug}`, JSON.stringify(cfg), {
        expirationTtl: 3600,
      });
    } catch {
      // Non-fatal cache sync error
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === 'ping') {
      ws.send('pong');
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close(1000, 'Normal closure');
    } catch {
      // ignore
    }
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    const slug = url.searchParams.get('slug') || this.env.DEFAULT_PROPERTY_SLUG || 'one-oasis';

    // 1. Hibernating WebSocket upgrade for live browser updates
    if (url.pathname === '/ws') {
      const upgradeHeader = request.headers.get('Upgrade');
      if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
        return new Response('Expected Upgrade: websocket', { status: 426 });
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    // 2. Read authoritative config
    if (url.pathname === '/config' && request.method === 'GET') {
      const cfg = this.readConfigFromSql();
      return Response.json(cfg);
    }

    // 3. Seed/initialize a brand new property DO with custom config
    if (url.pathname === '/seed' && request.method === 'POST') {
      const body = (await request.json()) as { config: AppConfig; actor?: string };
      if (!body?.config?.property || !Array.isArray(body?.config?.routes)) {
        return Response.json({ error: 'Invalid AppConfig payload.' }, { status: 400 });
      }
      const rev = this.writeConfigToSql(
        body.config,
        {
          action: 'seed_property',
          actor: body.actor || 'admin',
          summary: `Seeded property ${slug}`,
        },
        null
      );
      await this.updateKvCache(slug, body.config);
      return Response.json({ ok: true, rev, slug });
    }

    // 4. Transactional save + R2 backup + KV cache update + WebSocket broadcast
    if (url.pathname === '/save' && request.method === 'POST') {
      const body = (await request.json()) as { config: AppConfig; meta?: SaveMeta };
      const nextCfg = body?.config;
      if (!nextCfg?.property || !Array.isArray(nextCfg.routes) || !Array.isArray(nextCfg.spots)) {
        return Response.json({ error: 'Invalid APP_CONFIG structure.' }, { status: 400 });
      }

      // Backup current state to R2 before overwriting
      let backupKey: string | null = null;
      if (this.env.SNAPSHOTS_R2) {
        try {
          const prevCfg = this.readConfigFromSql();
          backupKey = `backups/${slug}/${Date.now()}.json`;
          await this.env.SNAPSHOTS_R2.put(backupKey, JSON.stringify(prevCfg, null, 2), {
            httpMetadata: { contentType: 'application/json; charset=utf-8' },
          });
        } catch {
          backupKey = null;
        }
      }

      const meta: SaveMeta = body.meta || {
        action: 'save_config',
        eventType: 'config_updated',
        actor: 'mcp',
        summary: 'Updated map configuration',
      };

      const rev = this.writeConfigToSql(nextCfg, meta, backupKey);
      await this.updateKvCache(slug, nextCfg);

      const broadcastClients = this.broadcastUpdate({
        type: 'config_updated',
        eventType: meta.eventType || 'config_updated',
        action: meta.action,
        summary: meta.summary,
        rev,
        slug,
        config: nextCfg,
      });

      return Response.json({
        storage: 'cloudflare-do-sqlite',
        slug,
        rev,
        backupKey,
        broadcastClients,
        spotCount: nextCfg.spots.length,
        routeCount: nextCfg.routes.length,
        videoCount: (nextCfg.videos || []).length,
        planCount: (nextCfg.plans || []).length,
      });
    }

    // 5. List revisions
    if (url.pathname === '/revisions' && request.method === 'GET') {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 15, 1), 50);
      const rows = [
        ...this.ctx.storage.sql.exec(
          `SELECT rev, actor, action, summary, r2_backup_key, created_at
           FROM revisions ORDER BY rev DESC LIMIT ?`,
          limit
        ),
      ] as unknown as RevisionRow[];
      return Response.json({ revisions: rows });
    }

    // 6. Restore a previous revision from its R2 backup
    if (url.pathname === '/restore' && request.method === 'POST') {
      const { rev } = (await request.json()) as { rev: number };
      const rows = [
        ...this.ctx.storage.sql.exec(
          `SELECT rev, r2_backup_key, summary FROM revisions WHERE rev = ? LIMIT 1`,
          rev
        ),
      ] as Array<{ rev: number; r2_backup_key: string | null; summary: string }>;

      if (!rows.length || !rows[0].r2_backup_key) {
        return Response.json(
          { error: `Revision ${rev} has no R2 backup available.` },
          { status: 404 }
        );
      }
      if (!this.env.SNAPSHOTS_R2) {
        return Response.json({ error: 'SNAPSHOTS_R2 bucket is not bound.' }, { status: 500 });
      }

      const obj = await this.env.SNAPSHOTS_R2.get(rows[0].r2_backup_key);
      if (!obj) {
        return Response.json(
          { error: `R2 backup object "${rows[0].r2_backup_key}" not found.` },
          { status: 404 }
        );
      }

      const restoredCfg = (await obj.json()) as AppConfig;
      const newRev = this.writeConfigToSql(
        restoredCfg,
        {
          action: 'restore_revision',
          eventType: 'config_restored',
          actor: 'mcp:admin',
          summary: `Restored state prior to revision #${rev}`,
        },
        null
      );
      await this.updateKvCache(slug, restoredCfg);

      const broadcastClients = this.broadcastUpdate({
        type: 'config_updated',
        eventType: 'config_restored',
        action: 'restore_revision',
        summary: `Restored revision #${rev}`,
        rev: newRev,
        slug,
        config: restoredCfg,
      });

      return Response.json({
        restoredFromRev: rev,
        newRev,
        broadcastClients,
        spotCount: restoredCfg.spots.length,
        planCount: (restoredCfg.plans || []).length,
      });
    }

    return new Response('Not found', { status: 404 });
  }
}
