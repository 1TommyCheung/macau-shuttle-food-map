import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(__dirname, '../server.mjs');
const prodHtmlPath = path.resolve(__dirname, '../../index.html');

async function callJson(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  assert.ok(res.content && res.content[0]?.text, `Empty response from ${name}`);
  return JSON.parse(res.content[0].text);
}

async function connectClient(serverArgs = []) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath, ...serverArgs],
    stderr: 'pipe',
  });
  const client = new Client(
    { name: 'mcp-verifier', version: '2.0.0' },
    { capabilities: {} }
  );
  await client.connect(transport);
  return client;
}

function validateHtmlScripts(htmlPath) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const scripts = [...html.matchAll(/<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/gi)].map(
    (m) => m[1]
  );
  assert.ok(scripts.length >= 2, `Expected >=2 inline scripts in ${htmlPath}`);
  scripts.forEach((s, i) => {
    new vm.Script(s, { filename: `${path.basename(htmlPath)}-script-${i}.js` });
  });
}

async function testReadAndResearch() {
  console.log('=== PHASE 1: Read, Planning, Schema & Live Research (prod index.html) ===');
  const client = await connectClient();

  try {
    const tools = await client.listTools();
    const resources = await client.listResources();
    const prompts = await client.listPrompts();

    console.log('Tools (' + tools.tools.length + '):', tools.tools.map((t) => t.name).join(', '));
    console.log('Resources (' + resources.resources.length + '):', resources.resources.map((r) => r.uri).join(', '));
    console.log('Prompts (' + prompts.prompts.length + '):', prompts.prompts.map((p) => p.name).join(', '));

    assert.equal(tools.tools.length, 17, 'Expected 17 MCP tools in full mode');
    assert.equal(resources.resources.length, 6, 'Expected 6 MCP resources');
    assert.equal(prompts.prompts.length, 4, 'Expected 4 MCP prompts');

    // Overview + schema guide
    const overview = await callJson(client, 'get_property_overview');
    assert.equal(overview.property.hubName, 'One Oasis');
    assert.equal(overview.totalSpots, 21);
    assert.equal(overview.routes.length, 3);
    assert.ok(overview.totalPlans >= 1, 'Expected at least 1 default saved plan');
    assert.ok(overview.routes[0].routeDistanceKm > 10, 'Expected decoded OSRM route distance');
    console.log('PASS get_property_overview:', overview.totalSpots, 'spots,', overview.totalPlans, 'plans');

    const schema = await callJson(client, 'get_map_schema_guide');
    assert.equal(schema.currentPropertyContext.hubName, 'One Oasis');
    assert.ok(schema.schemas.spot && schema.schemas.plan);
    console.log('PASS get_map_schema_guide');

    // Weekday vs weekend schedule check
    const c1Wknd = await callJson(client, 'get_route_details', { routeId: 'C1', dayType: 'weekend' });
    const c1Wkdy = await callJson(client, 'get_route_details', { routeId: 'C1', dayType: 'weekday' });
    assert.ok(c1Wkdy.departures.length > c1Wknd.departures.length);

    const sunM1 = await callJson(client, 'get_next_departures', {
      routeId: 'M1',
      dayOfWeek: 'Sun',
      atTime: '07:00',
      count: 3,
    });
    assert.equal(sunM1.routes[0].upcoming[0].time, '08:00');
    const monM1 = await callJson(client, 'get_next_departures', {
      routeId: 'M1',
      dayOfWeek: 'Mon',
      atTime: '07:00',
      count: 3,
    });
    assert.equal(monM1.routes[0].upcoming[0].time, '07:15');
    console.log('PASS schedule weekday/weekend rules');

    // Cantonese search, overnight hours & closed-day filter
    const cantoSearch = await callJson(client, 'search_spots', { query: '牛什' });
    assert.ok(cantoSearch.spots.some((s) => s.id === 'wai-kei-beef-offal'));
    const lateNight = await callJson(client, 'search_spots', { openAtTime: '01:30', openOnDay: 'Sun' });
    assert.ok(lateNight.spots.some((s) => s.id === 'wai-kei-beef-offal'));
    const wedCafes = await callJson(client, 'search_spots', { zone: 'M1', openAtTime: '11:00', openOnDay: 'Wed' });
    assert.ok(!wedCafes.spots.some((s) => s.id === 'margarets-cafe'));
    console.log('PASS search_spots (Cantonese, overnight, closed-day)');

    // Spot details & nearby
    const mouSam = await callJson(client, 'get_spot_details', { spotId: 'mou-sam-taipa' });
    assert.equal(mouSam.nearestShuttleStop.routeId, 'T1');
    const nearC4 = await callJson(client, 'find_nearby', { stopCode: 'C4', radiusMeters: 1000 });
    assert.ok(nearC4.nearestSpots.some((s) => s.id === 'le-buffet-parisian'));
    console.log('PASS get_spot_details & find_nearby');

    // Itinerary planner
    const satPlan = await callJson(client, 'plan_itinerary', {
      dayOfWeek: 'Sat',
      startTime: '10:30',
      durationHours: 6,
      zones: ['T1', 'C1'],
      mustIncludeSpotIds: ['mou-sam-taipa', 'le-buffet-parisian'],
      maxSpots: 4,
    });
    assert.equal(satPlan.outbound.mode, 'property-shuttle');
    assert.ok(satPlan.stops.some((s) => s.id === 'mou-sam-taipa'));
    const monPlan = await callJson(client, 'plan_itinerary', {
      dayOfWeek: 'Mon',
      startTime: '11:00',
      mustIncludeSpotIds: ['mou-sam-taipa'],
      maxSpots: 2,
    });
    assert.ok(monPlan.skippedClosedMustInclude.some((s) => s.id === 'mou-sam-taipa'));
    console.log('PASS plan_itinerary');

    // Live research_place (Nominatim + duplicate check + YouTube embed check)
    const researched = await callJson(client, 'research_place', {
      query: 'Taipa Houses Museum',
      category: 'walk',
      videoId: 'fxDrHwLkLNk',
    });
    assert.ok(researched.geocoded, 'Expected Taipa Houses Museum to geocode via Nominatim');
    assert.ok(researched.nearestShuttleStop, 'Expected nearest shuttle stop computed');
    assert.equal(researched.videoCheck?.embeddable, true, 'Expected fxDrHwLkLNk to be embeddable');
    assert.ok(researched.readyToSaveDraft?.coords?.length === 2);
    console.log(
      'PASS research_place: Taipa Houses ->',
      researched.topLocation.coords,
      'nearest stop',
      researched.nearestShuttleStop.stopCode,
      `(${researched.nearestShuttleStop.estimatedWalkMins}m walk), YouTube embeddable=${researched.videoCheck.embeddable}`
    );

    // Resources & Prompts
    const plansRes = await client.readResource({ uri: 'property://plans' });
    assert.ok(JSON.parse(plansRes.contents[0].text).length >= 1);
    const schemaRes = await client.readResource({ uri: 'property://schema' });
    assert.ok(JSON.parse(schemaRes.contents[0].text).howTheMapWorks);
    const customPrompt = await client.getPrompt({
      name: 'create_custom_day_plan',
      arguments: { request: 'nice lunch, scenic walk, dinner with coffee', dayOfWeek: 'Sun' },
    });
    assert.equal(customPrompt.messages.length, 1);
    console.log('PASS all resources & prompts');
  } finally {
    await client.close();
  }
}

async function testAuthoringAndPlanPublishing() {
  console.log('\n=== PHASE 2: Map Authoring, Custom Plan Publishing & Snapshot Export (temp copy) ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'macau-map-mcp-test-'));
  const tmpHtml = path.join(tmpDir, 'index.html');
  fs.copyFileSync(prodHtmlPath, tmpHtml);

  const client = await connectClient(['--config', tmpHtml]);
  try {
    // 1. Add a new spot via upsert_spot
    const createdSpot = await callJson(client, 'upsert_spot', {
      name: 'Carmo Promenade Coffee Stand',
      cn: '嘉模海濱咖啡',
      emoji: '☕',
      category: 'cafe',
      coords: [22.1531, 113.5592],
      address: 'Avenida da Praia, Taipa, Macau',
      hours: 'Daily 09:00 – 19:00',
      dishes: ['手沖咖啡 (Pour-over Coffee)', '葡式撻'],
      verifyMedia: false,
    });
    assert.equal(createdSpot.action, 'created');
    assert.equal(createdSpot.saved.spotCount, 22);
    validateHtmlScripts(tmpHtml);

    // Confirm hot-reload immediately sees the new spot
    const fetchedSpot = await callJson(client, 'get_spot_details', {
      spotId: createdSpot.spot.id,
    });
    assert.equal(fetchedSpot.cn, '嘉模海濱咖啡');
    assert.ok(fetchedSpot.shuttleTip.includes('Take'), 'Auto shuttleTip should be generated');
    console.log('PASS upsert_spot (create + hot-reload + JS syntax check):', createdSpot.spot.id);

    // 2. Update the spot via upsert_spot
    const updatedSpot = await callJson(client, 'upsert_spot', {
      id: createdSpot.spot.id,
      name: 'Carmo Promenade Coffee Stand',
      rating: 4.9,
      verifyMedia: false,
    });
    assert.equal(updatedSpot.action, 'updated');
    assert.equal(updatedSpot.spot.rating, 4.9);
    assert.equal(updatedSpot.saved.spotCount, 22);
    console.log('PASS upsert_spot (update)');

    // 3. Add a verified YouTube video via upsert_video (auto-fill title/channel from oEmbed) + reject invalid ID
    const badVid = await callJson(client, 'upsert_video', { videoId: 'INVALID0000' });
    assert.ok(badVid.error, 'Invalid YouTube ID must be rejected by default');
    const vid = await callJson(client, 'upsert_video', {
      videoId: 'fxDrHwLkLNk',
      spotId: createdSpot.spot.id,
      tag: 'Test Tag',
    });
    assert.ok(vid.video.title && vid.video.channel, 'Expected oEmbed title & channel');
    console.log('PASS upsert_video:', vid.video.title, 'by', vid.video.channel);

    // 4. Independently create and save a custom plan ("lunch + walk + dinner with coffee")
    const savedPlan = await callJson(client, 'save_plan', {
      title: 'Sunday Taipa Lunch, Waterfront Walk & Dinner + Coffee',
      summary: 'A relaxed Sunday plan: oyster noodles lunch, scenic Taipa Houses walk, dinner in Old Taipa, and coffee.',
      dayOfWeek: 'Sun',
      startTime: '11:30',
      color: '#0D9488',
      steps: [
        {
          type: 'lunch',
          time: '12:00',
          endTime: '13:00',
          spotId: 'mou-sam-taipa',
          note: 'Oyster & minced pork rice noodles (肉碎蠔仔米粉).',
        },
        {
          type: 'walk',
          time: '13:15',
          endTime: '14:45',
          title: 'Scenic Walk at Taipa Houses & Wetland Boardwalk',
          locationQuery: 'Taipa Houses Museum',
          note: 'Leisurely lakefront stroll with Cotai Strip views.',
        },
        {
          type: 'coffee',
          time: '15:00',
          endTime: '16:00',
          spotId: 'sei-kee-cafe',
          note: 'Charcoal claypot coffee & thick egg toast.',
        },
        {
          type: 'dinner',
          time: '18:30',
          endTime: '20:30',
          spotId: 'antonio-taipa',
          note: 'Portuguese seafood rice & bacalhau dinner.',
        },
      ],
    });
    assert.equal(savedPlan.action, 'created');
    assert.equal(savedPlan.plan.steps.length, 4);
    assert.ok(savedPlan.plan.steps[1].coords.length === 2, 'Walk step should be auto-geocoded');
    assert.ok(savedPlan.plan.outboundShuttle?.routeId, 'Outbound shuttle should be synced');
    assert.ok(savedPlan.plan.returnShuttle?.routeId, 'Return shuttle should be synced');
    validateHtmlScripts(tmpHtml);

    const listedPlans = await callJson(client, 'list_plans');
    assert.equal(listedPlans.plans[0].id, savedPlan.plan.id, 'Newest plan should appear first');
    console.log(
      'PASS save_plan & list_plans:',
      savedPlan.plan.id,
      '| outbound:',
      savedPlan.plan.outboundShuttle.routeId,
      savedPlan.plan.outboundShuttle.departureTime,
      '| return:',
      savedPlan.plan.returnShuttle.routeId
    );

    // 5. Update route notes without losing pre-baked OSRM geometry
    const updRoute = await callJson(client, 'update_route', {
      routeId: 'T1',
      notes: 'Test updated T1 note.',
    });
    assert.ok(updRoute.updatedRoute.routeDistanceKm > 10, 'Pre-baked OSRM geometry must stay intact');
    validateHtmlScripts(tmpHtml);
    console.log('PASS update_route (preserves pre-baked OSRM polyline)');

    // 6. Export standalone HTML snapshot
    const snap = await callJson(client, 'export_map_snapshot', {
      filename: 'sunday-test-snapshot',
      format: 'html',
    });
    assert.ok(fs.existsSync(snap.savedPath), 'Snapshot file should exist on disk');
    validateHtmlScripts(snap.savedPath);
    console.log('PASS export_map_snapshot:', snap.savedPath, `(${snap.bytes} bytes)`);

    // 7. Delete plan & remove spot
    const delPlan = await callJson(client, 'delete_plan', { planId: savedPlan.plan.id });
    assert.equal(delPlan.removed.id, savedPlan.plan.id);
    const delSpot = await callJson(client, 'remove_spot', {
      spotId: createdSpot.spot.id,
      removeLinkedVideos: true,
    });
    assert.equal(delSpot.removed.id, createdSpot.spot.id);
    assert.equal(delSpot.saved.spotCount, 21);
    validateHtmlScripts(tmpHtml);
    console.log('PASS delete_plan & remove_spot');
  } finally {
    await client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testReadOnlyMode() {
  console.log('\n=== PHASE 3: --readonly Mode Guardrail ===');
  const client = await connectClient(['--readonly']);
  try {
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    assert.equal(names.length, 10, 'Expected only 10 read/research tools in --readonly mode');
    assert.ok(!names.includes('upsert_spot'), 'upsert_spot must be hidden in --readonly mode');
    assert.ok(!names.includes('save_plan'), 'save_plan must be hidden in --readonly mode');
    assert.ok(names.includes('research_place'), 'research_place must remain available in --readonly mode');
    console.log('PASS --readonly mode exposes', names.length, 'read/research tools and hides all write tools');
  } finally {
    await client.close();
  }
}

async function run() {
  await testReadAndResearch();
  await testAuthoringAndPlanPublishing();
  await testReadOnlyMode();
  console.log('\nALL MCP v2.0 VERIFICATION CHECKS PASSED!');
}

run().catch((err) => {
  console.error('MCP VERIFICATION FAILED:', err);
  process.exit(1);
});
