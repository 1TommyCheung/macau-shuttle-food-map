import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfRoot = path.resolve(__dirname, '..');
const PORT = 8791;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const ADMIN_TOKEN = 'test-admin-secret-123';
const PLAN_TOKEN = 'test-plan-secret-456';

async function waitForHealth(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE_URL}/health`);
      if (r.ok) return await r.json();
    } catch {
      // still starting
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('Timed out waiting for wrangler dev /health');
}

async function connectHttpMcp(endpointPath, token = null) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}${endpointPath}`), {
    requestInit: { headers },
  });
  const client = new Client({ name: 'cf-verifier', version: '2.0.0' }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

async function callJson(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  assert.ok(res.content && res.content[0]?.text, `Empty response from ${name}`);
  return JSON.parse(res.content[0].text);
}

async function run() {
  // Ensure assets & seed config are synced
  const syncProc = spawn(process.execPath, [path.join(cfRoot, 'scripts/sync-assets.mjs')], {
    cwd: cfRoot,
    stdio: 'inherit',
  });
  await new Promise((resolve, reject) => {
    syncProc.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`sync exit ${code}`))));
  });

  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-explorer-wrangler-'));
  const wranglerBin = path.join(cfRoot, 'node_modules/.bin/wrangler');

  const wrangler = spawn(
    wranglerBin,
    [
      'dev',
      '--ip',
      '127.0.0.1',
      '--port',
      String(PORT),
      '--persist-to',
      persistDir,
      '--var',
      `MCP_ADMIN_TOKEN:${ADMIN_TOKEN}`,
      '--var',
      `MCP_PLAN_TOKEN:${PLAN_TOKEN}`,
    ],
    {
      cwd: cfRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: '1' },
    }
  );

  let logs = '';
  wrangler.stdout.on('data', (d) => (logs += d.toString()));
  wrangler.stderr.on('data', (d) => (logs += d.toString()));

  let ws = null;
  try {
    const health = await waitForHealth();
    assert.equal(health.status, 'ok');
    assert.equal(health.runtime, 'cloudflare-workers');
    assert.equal(health.hubName, 'One Oasis');
    assert.equal(health.spots, 21);
    console.log('PASS /health:', JSON.stringify(health));

    // 1. Verify HTMLRewriter hydration on GET /
    const pageHtml = await (await fetch(`${BASE_URL}/`)).text();
    assert.ok(pageHtml.includes('window.__CLOUDFLARE_HYDRATED_CONFIG__'), 'Expected hydrated config');
    assert.ok(pageHtml.includes('window.__CLOUDFLARE_SYNC__'), 'Expected WS sync hook');
    console.log('PASS GET / HTMLRewriter hydration');

    // 2. Connect real WebSocket to PropertyHubDO for live sync verification
    const wsMessages = [];
    ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('WebSocket open timeout')), 5000);
      ws.addEventListener('open', () => {
        clearTimeout(t);
        resolve();
      });
      ws.addEventListener('error', (err) => {
        clearTimeout(t);
        reject(err);
      });
    });
    ws.addEventListener('message', (evt) => {
      try {
        wsMessages.push(JSON.parse(String(evt.data)));
      } catch {
        wsMessages.push(String(evt.data));
      }
    });
    console.log('PASS WebSocket connected to PropertyHubDO (/ws)');

    // 3. Verify scoped MCP auth (unauth=read, bad token=401, plan=12 tools, admin=19 tools)
    const badResp = await fetch(`${BASE_URL}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer wrong-token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    assert.equal(badResp.status, 401, 'Invalid token must return 401');

    const readClient = await connectHttpMcp('/mcp', null);
    const readTools = (await readClient.listTools()).tools.map((t) => t.name);
    assert.equal(readTools.length, 10, `Expected 10 read tools, got ${readTools.length}`);
    assert.ok(!readTools.includes('save_plan'));
    await readClient.close();

    const planClient = await connectHttpMcp('/mcp', PLAN_TOKEN);
    const planTools = (await planClient.listTools()).tools.map((t) => t.name);
    assert.equal(planTools.length, 12, `Expected 12 plan tools, got ${planTools.length}`);
    assert.ok(planTools.includes('save_plan'));
    assert.ok(!planTools.includes('upsert_spot'));
    console.log('PASS Scoped MCP Auth (401 bad token | read=10 | plan=12)');

    // 4. Call save_plan via remote HTTP MCP and verify instant WebSocket push!
    const savedPlan = await callJson(planClient, 'save_plan', {
      title: 'Cloudflare Live Lunch, Walk & Dinner + Coffee',
      summary: 'Created via remote Cloudflare Streamable HTTP MCP.',
      dayOfWeek: 'Sun',
      startTime: '11:30',
      color: '#0D9488',
      steps: [
        { type: 'lunch', time: '12:00', endTime: '13:00', spotId: 'mou-sam-taipa' },
        {
          type: 'walk',
          time: '13:15',
          endTime: '14:30',
          title: 'Taipa Houses Lakeside Stroll',
          coords: [22.153, 113.5594],
        },
        { type: 'coffee', time: '14:45', endTime: '15:30', spotId: 'sei-kee-cafe' },
        { type: 'dinner', time: '18:30', endTime: '20:15', spotId: 'antonio-taipa' },
      ],
    });
    assert.equal(savedPlan.action, 'created');
    assert.ok(savedPlan.saved.broadcastClients >= 1, 'Expected DO to broadcast to connected WS client');

    // Wait briefly for WebSocket delivery
    await new Promise((r) => setTimeout(r, 300));
    const planPush = wsMessages.find(
      (m) => typeof m === 'object' && m.type === 'config_updated' && m.eventType === 'plans_updated'
    );
    assert.ok(planPush, 'Expected open WebSocket to receive plans_updated push!');
    assert.equal(planPush.config.plans[0].id, savedPlan.plan.id);
    await planClient.close();
    console.log(
      'PASS save_plan -> PropertyHubDO SQLite -> LIVE WebSocket broadcast received:',
      planPush.config.plans[0].title
    );

    // 5. Admin MCP: upsert_spot, export_map_snapshot to R2, list_revisions, restore_revision
    const adminClient = await connectHttpMcp('/mcp', ADMIN_TOKEN);
    const adminTools = (await adminClient.listTools()).tools.map((t) => t.name);
    assert.equal(adminTools.length, 19, `Expected 19 admin tools, got ${adminTools.length}`);

    const spotRes = await callJson(adminClient, 'upsert_spot', {
      name: 'Edge Coffee Bar',
      cn: '海濱精品咖啡',
      emoji: '☕',
      category: 'cafe',
      coords: [22.1532, 113.5591],
      verifyMedia: false,
    });
    assert.equal(spotRes.action, 'created');
    assert.equal(spotRes.saved.spotCount, 22);

    const snapRes = await callJson(adminClient, 'export_map_snapshot', {
      filename: 'cf-test-snapshot',
      format: 'html',
    });
    assert.equal(snapRes.storage, 'cloudflare-r2');
    const snapDownload = await fetch(snapRes.downloadUrl);
    assert.equal(snapDownload.status, 200);
    const snapText = await snapDownload.text();
    assert.ok(snapText.includes('Edge Coffee Bar'), 'R2 HTML snapshot should include new spot');
    console.log('PASS Admin upsert_spot + R2 export_map_snapshot:', snapRes.downloadUrl);

    // Revision history + rollback
    const revs = await callJson(adminClient, 'list_revisions', { limit: 5 });
    assert.ok(revs.revisions.length >= 2);
    const spotRev = revs.revisions.find((r) => r.action === 'create_spot');
    assert.ok(spotRev, 'Expected create_spot revision row');
    const restored = await callJson(adminClient, 'restore_revision', { rev: spotRev.rev });
    assert.equal(restored.spotCount, 21, 'Rollback should restore 21 spots from R2 backup');
    await adminClient.close();
    console.log('PASS list_revisions & restore_revision (rolled back to 21 spots cleanly)');

    // 6. On-the-fly standalone download (/snapshot.html)
    const dlSnap = await fetch(`${BASE_URL}/snapshot.html`);
    assert.equal(dlSnap.status, 200);
    assert.ok((await dlSnap.text()).includes('Cloudflare Live Lunch, Walk & Dinner + Coffee'));
    console.log('PASS GET /snapshot.html standalone offline export');

    // 7. Multi-property tenancy: create /p/tokyo-midtown via POST /api/properties
    const seedCfg = await (await fetch(`${BASE_URL}/api/config`)).json();
    const tokyoCfg = structuredClone(seedCfg);
    tokyoCfg.property.title = 'Tokyo Midtown Shuttle & Ramen Explorer';
    tokyoCfg.property.hubName = 'Tokyo Midtown Residence';
    tokyoCfg.locale.timeZone = 'Asia/Tokyo';
    tokyoCfg.spots = tokyoCfg.spots.slice(0, 2);

    const createProp = await fetch(`${BASE_URL}/api/properties`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ADMIN_TOKEN}`,
      },
      body: JSON.stringify({ slug: 'tokyo-midtown', config: tokyoCfg }),
    });
    assert.equal(createProp.status, 200);
    const tokyoRead = await connectHttpMcp('/p/tokyo-midtown/mcp', null);
    const tokyoOverview = await callJson(tokyoRead, 'get_property_overview');
    assert.equal(tokyoOverview.property.hubName, 'Tokyo Midtown Residence');
    assert.equal(tokyoOverview.totalSpots, 2);
    await tokyoRead.close();
    console.log('PASS Multi-property tenancy (/p/tokyo-midtown isolated DO & MCP)');

    console.log('\nALL CLOUDFLARE EDGE ARCHITECTURE CHECKS PASSED!');
  } catch (err) {
    console.error('\n--- WRANGLER LOGS ---\n', logs);
    throw err;
  } finally {
    if (ws) ws.close();
    wrangler.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    fs.rmSync(persistDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('CLOUDFLARE VERIFICATION FAILED:', err);
  process.exit(1);
});
