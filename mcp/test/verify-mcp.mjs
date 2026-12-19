import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(__dirname, '../server.mjs');

async function callJson(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  assert.ok(res.content && res.content[0]?.text, `Empty response from ${name}`);
  return JSON.parse(res.content[0].text);
}

async function run() {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    stderr: 'pipe',
  });

  const client = new Client(
    { name: 'mcp-verifier', version: '1.0.0' },
    { capabilities: {} }
  );

  await client.connect(transport);

  try {
    // 1. List tools, resources, prompts
    const tools = await client.listTools();
    const resources = await client.listResources();
    const prompts = await client.listPrompts();

    console.log('Tools:', tools.tools.map((t) => t.name).join(', '));
    console.log('Resources:', resources.resources.map((r) => r.uri).join(', '));
    console.log('Prompts:', prompts.prompts.map((p) => p.name).join(', '));

    assert.equal(tools.tools.length, 7, 'Expected 7 MCP tools');
    assert.equal(resources.resources.length, 4, 'Expected 4 MCP resources');
    assert.equal(prompts.prompts.length, 2, 'Expected 2 MCP prompts');

    // 1b. Route details weekday vs weekend filter check
    const c1Wknd = await callJson(client, 'get_route_details', { routeId: 'C1', dayType: 'weekend' });
    const c1Wkdy = await callJson(client, 'get_route_details', { routeId: 'C1', dayType: 'weekday' });
    assert.ok(c1Wkdy.departures.length > c1Wknd.departures.length, 'C1 weekday should have more trips than weekend');
    console.log('PASS get_route_details: C1 weekday=', c1Wkdy.departures.length, 'trips, weekend=', c1Wknd.departures.length, 'trips');

    // 2. Overview check (verifies single-source-of-truth extraction from index.html)
    const overview = await callJson(client, 'get_property_overview');
    assert.equal(overview.property.hubName, 'One Oasis');
    assert.equal(overview.totalSpots, 21);
    assert.equal(overview.routes.length, 3);
    assert.ok(overview.routes[0].routeDistanceKm > 10, 'Expected decoded OSRM route distance');
    console.log('PASS get_property_overview:', overview.totalSpots, 'spots,', overview.routes.map((r) => `${r.id}=${r.routeDistanceKm}km`).join(', '));

    // 3. Weekday vs Weekend departure check (Sunday 07:00 on M1 must skip MS-1..MS-3 and return 08:00!)
    const sunM1 = await callJson(client, 'get_next_departures', {
      routeId: 'M1',
      dayOfWeek: 'Sun',
      atTime: '07:00',
      count: 3,
    });
    assert.equal(sunM1.routes[0].upcoming[0].time, '08:00', 'Sunday M1 should skip weekday MS-1..3');

    const monM1 = await callJson(client, 'get_next_departures', {
      routeId: 'M1',
      dayOfWeek: 'Mon',
      atTime: '07:00',
      count: 3,
    });
    assert.equal(monM1.routes[0].upcoming[0].time, '07:15', 'Monday M1 should include MS-1 at 07:15');
    console.log('PASS get_next_departures: Sun 07:00 ->', sunM1.routes[0].upcoming[0].label, '| Mon 07:00 ->', monM1.routes[0].upcoming[0].label);

    // 4. Cantonese search + closed-day filter (Margaret's closed Wed, Mou Sam closed Mon, Wai Kei open overnight 01:30!)
    const cantoSearch = await callJson(client, 'search_spots', { query: '牛什' });
    assert.ok(cantoSearch.spots.some((s) => s.id === 'wai-kei-beef-offal'), 'Expected Wai Kei on Cantonese search 牛什');

    const lateNight = await callJson(client, 'search_spots', { openAtTime: '01:30', openOnDay: 'Sun' });
    assert.ok(lateNight.spots.some((s) => s.id === 'wai-kei-beef-offal'), 'Wai Kei should be open at 01:30 overnight');

    const wedCafes = await callJson(client, 'search_spots', { zone: 'M1', openAtTime: '11:00', openOnDay: 'Wed' });
    assert.ok(!wedCafes.spots.some((s) => s.id === 'margarets-cafe'), "Margaret's Cafe must be excluded on Wed");
    console.log('PASS search_spots: Cantonese 牛什 found, overnight 01:30 open verified, Wed closure respected');

    // 5. Spot details & nearby check
    const mouSam = await callJson(client, 'get_spot_details', { spotId: 'mou-sam-taipa' });
    assert.equal(mouSam.nearestShuttleStop.routeId, 'T1');
    assert.ok(mouSam.nearestShuttleStop.distanceMeters < 800);

    const nearC4 = await callJson(client, 'find_nearby', { stopCode: 'C4', radiusMeters: 1000 });
    assert.ok(nearC4.nearestSpots.some((s) => s.id === 'le-buffet-parisian'), 'Parisian Le Buffet should be near C4');
    console.log('PASS get_spot_details & find_nearby: Mou Sam ->', mouSam.nearestShuttleStop.stopCode, `(${mouSam.nearestShuttleStop.distanceMeters}m) | C4 nearby:`, nearC4.nearestSpots.length, 'spots');

    // 6. Full shuttle-synced itinerary planning (Taipa/Cotai Saturday trip + Monday closed-spot warning)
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
    assert.ok(satPlan.stops.some((s) => s.id === 'le-buffet-parisian'));

    const monPlan = await callJson(client, 'plan_itinerary', {
      dayOfWeek: 'Mon',
      startTime: '11:00',
      mustIncludeSpotIds: ['mou-sam-taipa'],
      maxSpots: 2,
    });
    assert.ok(monPlan.skippedClosedMustInclude.some((s) => s.id === 'mou-sam-taipa'), 'Monday plan should flag Mou Sam closed');
    console.log('PASS plan_itinerary: Sat plan scheduled', satPlan.stops.length, 'stops via', satPlan.outbound.routeId, satPlan.outbound.departureTime, '| Mon closure warning triggered cleanly');

    // 7. Read a resource & get a prompt
    const bpRes = await client.readResource({ uri: 'property://blueprint' });
    assert.ok(bpRes.contents[0].text.includes('APP_CONFIG'));
    const prompt = await client.getPrompt({ name: 'plan_day_trip', arguments: { dayOfWeek: 'Saturday', startTime: '10:00' } });
    assert.ok(prompt.messages.length === 1);
    console.log('PASS resources & prompts verified!');

    console.log('\nALL MCP VERIFICATION CHECKS PASSED!');
  } finally {
    await client.close();
  }
}

run().catch((err) => {
  console.error('MCP VERIFICATION FAILED:', err);
  process.exit(1);
});
