#!/usr/bin/env node
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

import { createConfigLoader } from './lib/config-loader.mjs';
import {
  DAY_LABELS,
  checkSpotOpen,
  getDestinationNow,
  getUpcomingDepartures,
  isDepartureActiveOnDay,
  normalizeDeparture,
  parseDayOfWeek,
  parseHHMM,
} from './lib/schedule.mjs';
import {
  computeRouteDistanceKm,
  enrichSpot,
  findNearby,
  planItinerary,
} from './lib/planner.mjs';

function parseCliArgs(argv) {
  const args = { config: null, http: false, port: 3100, host: '127.0.0.1' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config' && argv[i + 1]) args.config = argv[++i];
    else if (a === '--http') args.http = true;
    else if (a === '--port' && argv[i + 1]) args.port = Number(argv[++i]) || 3100;
    else if (a === '--host' && argv[i + 1]) args.host = argv[++i];
  }
  return args;
}

function jsonContent(obj) {
  return {
    content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }],
  };
}

export function buildMcpServer(loader) {
  const initialConfig = loader.load();
  const server = new McpServer({
    name: 'property-transit-lifestyle-mcp',
    version: '1.0.0',
  });

  // ===========================================================================
  // TOOLS
  // ===========================================================================

  server.registerTool(
    'get_property_overview',
    {
      title: 'Get Property & Transit Overview',
      description:
        'Returns property hub metadata, destination timezone & current local time, available shuttle routes, filter zones, categories, and total curated spots.',
      inputSchema: {},
    },
    async () => {
      const cfg = loader.load();
      const now = getDestinationNow(cfg.locale.timeZone);
      const categories = [...new Set(cfg.spots.map((s) => s.category || 'general'))].sort();

      return jsonContent({
        property: {
          title: cfg.property.title,
          hubName: cfg.property.hubName,
          hubLocalName: cfg.property.hubLocalName,
          subtitle: cfg.property.subtitle,
        },
        locale: {
          ...cfg.locale,
          currentLocalTime: `${now.isoDate} ${now.timeStr} (${now.dayLabel})`,
        },
        zones: cfg.zones,
        categories,
        totalSpots: cfg.spots.length,
        totalVideos: (cfg.videos || []).length,
        routes: cfg.routes.map((r) => ({
          id: r.id,
          shortLabel: r.shortLabel,
          name: r.name,
          localName: r.localName,
          stopCount: r.stops.length,
          departureCount: r.departures.length,
          routeDistanceKm: computeRouteDistanceKm(r),
          effectiveDate: r.effectiveDate,
          notes: r.notes,
        })),
      });
    }
  );

  server.registerTool(
    'get_next_departures',
    {
      title: 'Get Next Shuttle Departures',
      description:
        'Computes timezone-locked, weekday/weekend-aware upcoming shuttle departures from the property hub. Supports checking live right now or planning for any future dayOfWeek and HH:MM time.',
      inputSchema: {
        routeId: z
          .string()
          .optional()
          .describe('Optional route ID (e.g. "T1", "C1", "M1"). Omit to get all routes.'),
        dayOfWeek: z
          .string()
          .optional()
          .describe('Optional day of week (e.g. "Mon", "Sat", "Sunday"). Defaults to today in destination timezone.'),
        atTime: z
          .string()
          .optional()
          .describe('Optional 24h time in HH:MM format (e.g. "08:05", "19:45"). Defaults to current destination time.'),
        count: z
          .number()
          .int()
          .min(1)
          .max(15)
          .optional()
          .describe('Number of upcoming departures to return per route (default 4).'),
      },
    },
    async ({ routeId, dayOfWeek, atTime, count = 4 }) => {
      const cfg = loader.load();
      const routes = routeId
        ? cfg.routes.filter((r) => r.id.toUpperCase() === routeId.toUpperCase())
        : cfg.routes;

      if (routeId && routes.length === 0) {
        return jsonContent({
          error: `Route "${routeId}" not found. Available routes: ${cfg.routes.map((r) => r.id).join(', ')}`,
        });
      }

      const results = routes.map((r) =>
        getUpcomingDepartures(r, {
          timeZone: cfg.locale.timeZone,
          atTime,
          dayOfWeek,
          count,
        })
      );

      return jsonContent({
        hubName: cfg.property.hubName,
        timeZone: cfg.locale.timeZone,
        routes: results,
      });
    }
  );

  server.registerTool(
    'get_route_details',
    {
      title: 'Get Full Shuttle Route Timetable & Stops',
      description:
        'Returns full ordered stops (with coordinates, local names, and conditional stop notes) and complete departure schedule for a shuttle route, optionally filtered by weekday or weekend.',
      inputSchema: {
        routeId: z.string().describe('Route ID (e.g. "T1", "C1", "M1").'),
        dayType: z
          .enum(['all', 'today', 'weekday', 'weekend'])
          .optional()
          .describe('Filter departures by day type (default "all").'),
      },
    },
    async ({ routeId, dayType = 'all' }) => {
      const cfg = loader.load();
      const route = cfg.routes.find((r) => r.id.toUpperCase() === routeId.toUpperCase());
      if (!route) {
        return jsonContent({
          error: `Route "${routeId}" not found. Available: ${cfg.routes.map((r) => r.id).join(', ')}`,
        });
      }

      const now = getDestinationNow(cfg.locale.timeZone);
      const normalized = route.departures.map(normalizeDeparture);
      let filtered = normalized;
      if (dayType === 'today') {
        filtered = normalized.filter((d) => isDepartureActiveOnDay(d, now.dayIndex));
      } else if (dayType === 'weekday') {
        filtered = normalized.filter((d) => isDepartureActiveOnDay(d, 1));
      } else if (dayType === 'weekend') {
        filtered = normalized.filter((d) => isDepartureActiveOnDay(d, 0));
      }

      return jsonContent({
        id: route.id,
        name: route.name,
        localName: route.localName,
        effectiveDate: route.effectiveDate,
        notes: route.notes,
        routeDistanceKm: computeRouteDistanceKm(route),
        dayTypeFilter: dayType,
        departures: filtered.map((d) => ({
          time: d.time,
          label: d.label,
          tag: d.tag,
          days: d.days,
        })),
        stops: route.stops,
      });
    }
  );

  server.registerTool(
    'search_spots',
    {
      title: 'Search & Filter Curated Spots',
      description:
        'Search curated local food & lifestyle spots by keyword (English or Cantonese name/dishes), zone, shuttle route, category, minimum rating, or whether the spot is open at a specific day/time.',
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe('Free-text keyword matching name, Cantonese name, dishes, address, or description (e.g. "牛什", "lobster", "buffet", "tart", "蠔仔").'),
        zone: z.string().optional().describe('Zone filter (e.g. "T1", "C1", "M1", "COLOANE").'),
        routeId: z.string().optional().describe('Preferred shuttle route ID (e.g. "T1", "C1", "M1").'),
        category: z
          .string()
          .optional()
          .describe('Category filter (e.g. "noodles", "street-food", "buffet", "bakery", "cafe", "dining", "brunch", "fine-dining").'),
        minRating: z.number().min(0).max(5).optional().describe('Minimum rating (e.g. 4.5).'),
        openAtTime: z
          .string()
          .optional()
          .describe('Optional 24h time in HH:MM to filter spots open at that time (e.g. "23:00", "09:30").'),
        openOnDay: z
          .string()
          .optional()
          .describe('Optional day of week (e.g. "Mon", "Wed", "Sun") used with openAtTime. Defaults to today.'),
        onlyNew: z.boolean().optional().describe('If true, return only spots marked as NEW.'),
      },
    },
    async ({ query, zone, routeId, category, minRating, openAtTime, openOnDay, onlyNew }) => {
      const cfg = loader.load();
      const now = getDestinationNow(cfg.locale.timeZone);
      const checkDayIdx = parseDayOfWeek(openOnDay) ?? now.dayIndex;
      const checkMin = parseHHMM(openAtTime);

      let matches = cfg.spots.map((s) => enrichSpot(cfg, s));

      if (zone && zone.toUpperCase() !== 'ALL') {
        matches = matches.filter((s) => String(s.zone).toUpperCase() === zone.toUpperCase());
      }
      if (routeId) {
        matches = matches.filter((s) => String(s.busRoute || '').toUpperCase() === routeId.toUpperCase());
      }
      if (category) {
        matches = matches.filter((s) => String(s.category || '').toLowerCase() === category.toLowerCase());
      }
      if (typeof minRating === 'number') {
        matches = matches.filter((s) => Number(s.rating || 0) >= minRating);
      }
      if (onlyNew) {
        matches = matches.filter((s) => Boolean(s.isNew));
      }
      if (query) {
        const q = query.trim().toLowerCase();
        matches = matches.filter((s) => {
          const hay = [
            s.name,
            s.cn,
            s.category,
            s.zoneLabel,
            s.address,
            s.description,
            s.shuttleTip,
            ...(s.dishes || []),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return hay.includes(q);
        });
      }

      if (checkMin !== null || openOnDay) {
        const evalMin = checkMin ?? now.minutesOfDay;
        matches = matches
          .map((s) => ({
            ...s,
            openStatus: checkSpotOpen(s.hours, checkDayIdx, evalMin),
          }))
          .filter((s) => s.openStatus.isOpen !== false);
      }

      return jsonContent({
        count: matches.length,
        evaluatedAt:
          checkMin !== null || openOnDay
            ? { day: DAY_LABELS[checkDayIdx], time: openAtTime || now.hhmm, timeZone: cfg.locale.timeZone }
            : null,
        spots: matches.map((s) => ({
          id: s.id,
          name: s.name,
          cantoneseName: s.cn,
          emoji: s.emoji,
          category: s.category,
          isNew: Boolean(s.isNew),
          zone: s.zone,
          zoneLabel: s.zoneLabel,
          rating: s.rating,
          hours: s.hours,
          openStatus: s.openStatus || null,
          dishes: s.dishes,
          shuttleTip: s.shuttleTip,
          nearestShuttleStop: s.nearestShuttleStop,
          coords: s.coords,
        })),
      });
    }
  );

  server.registerTool(
    'get_spot_details',
    {
      title: 'Get Full Spot Details & Shuttle Directions',
      description:
        'Returns full details for a specific spot by ID: Cantonese name & dishes, address, opening hours, current open/closed status, nearest shuttle stop with walking distance, Google Maps URL, and YouTube preview URL.',
      inputSchema: {
        spotId: z.string().describe('Unique spot ID slug (e.g. "mou-sam-taipa", "wai-kei-beef-offal", "hampton-court-londoner").'),
      },
    },
    async ({ spotId }) => {
      const cfg = loader.load();
      const spot = cfg.spots.find((s) => s.id === spotId);
      if (!spot) {
        return jsonContent({
          error: `Spot "${spotId}" not found. Available IDs: ${cfg.spots.map((s) => s.id).join(', ')}`,
        });
      }

      const now = getDestinationNow(cfg.locale.timeZone);
      const enriched = enrichSpot(cfg, spot);
      const openNow = checkSpotOpen(spot.hours, now.dayIndex, now.minutesOfDay);
      const route = cfg.routes.find((r) => r.id === spot.busRoute);
      const nextBuses = route
        ? getUpcomingDepartures(route, { timeZone: cfg.locale.timeZone, count: 3 })
        : null;

      return jsonContent({
        ...enriched,
        openNow: {
          checkedAt: `${now.dayLabel} ${now.hhmm} (${cfg.locale.timeZone})`,
          ...openNow,
        },
        nextShuttleDepartures: nextBuses?.upcoming || [],
      });
    }
  );

  server.registerTool(
    'find_nearby',
    {
      title: 'Find Nearby Shuttle Stops & Spots',
      description:
        'Uses Haversine distance to find the nearest shuttle stops and curated food/lifestyle spots around GPS coordinates (lat, lng), a spotId, or a shuttle stopCode (e.g. "C4", "M4", "T5").',
      inputSchema: {
        lat: z.number().optional().describe('Latitude in WGS-84.'),
        lng: z.number().optional().describe('Longitude in WGS-84.'),
        spotId: z.string().optional().describe('Optional spot ID to search around.'),
        stopCode: z.string().optional().describe('Optional shuttle stop code (e.g. "T4", "C4", "M4").'),
        radiusMeters: z
          .number()
          .min(100)
          .max(20000)
          .optional()
          .describe('Search radius in meters (default 1500).'),
        limit: z.number().int().min(1).max(20).optional().describe('Max results per category (default 8).'),
      },
    },
    async (args) => {
      const cfg = loader.load();
      try {
        return jsonContent(findNearby(cfg, args));
      } catch (err) {
        return jsonContent({ error: err.message });
      }
    }
  );

  server.registerTool(
    'plan_itinerary',
    {
      title: 'Plan Shuttle-Synced Food & Activity Itinerary',
      description:
        'Builds a realistic, opening-hours-verified, geographically sequenced itinerary starting from the property hub, synced to actual weekday/weekend shuttle departures and last-bus return cutoffs.',
      inputSchema: {
        startTime: z
          .string()
          .optional()
          .describe('Start time in 24h HH:MM (e.g. "10:00", "17:30"). Defaults to current destination time.'),
        dayOfWeek: z
          .string()
          .optional()
          .describe('Day of week (e.g. "Sat", "Wednesday", "Mon"). Defaults to today in destination timezone.'),
        durationHours: z
          .number()
          .min(1)
          .max(14)
          .optional()
          .describe('Target trip duration in hours (default 5).'),
        zones: z
          .array(z.string())
          .optional()
          .describe('Optional zone filter array (e.g. ["T1", "C1"] or ["M1"]).'),
        categories: z
          .array(z.string())
          .optional()
          .describe('Optional categories (e.g. ["noodles", "street-food", "bakery", "buffet", "cafe"]).'),
        mustIncludeSpotIds: z
          .array(z.string())
          .optional()
          .describe('Spot IDs to prioritize/guarantee in the itinerary.'),
        excludeSpotIds: z
          .array(z.string())
          .optional()
          .describe('Spot IDs to exclude (e.g. already stamped in passport).'),
        maxSpots: z
          .number()
          .int()
          .min(1)
          .max(8)
          .optional()
          .describe('Maximum number of stops to schedule (default 4).'),
        pacing: z
          .enum(['relaxed', 'balanced', 'packed'])
          .optional()
          .describe('Trip pacing: relaxed (~85m/spot), balanced (~60m/spot), or packed (~45m/spot).'),
      },
    },
    async (args) => {
      const cfg = loader.load();
      return jsonContent(planItinerary(cfg, args));
    }
  );

  // ===========================================================================
  // RESOURCES
  // ===========================================================================

  server.registerResource(
    'property-overview',
    'property://overview',
    {
      title: `${initialConfig.property.hubName} Property Overview`,
      description: 'Property metadata, locale, zones, and route summaries.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const cfg = loader.load();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(
              { property: cfg.property, locale: cfg.locale, zones: cfg.zones },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.registerResource(
    'property-routes',
    'property://routes',
    {
      title: `${initialConfig.property.hubName} Shuttle Routes & Timetables`,
      description: 'All shuttle routes, stops, coordinates, and departure arrays.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const cfg = loader.load();
      const routesWithoutPolyline = cfg.routes.map(({ encodedPath, ...rest }) => ({
        ...rest,
        hasPrebakedRoadGeometry: Boolean(encodedPath),
      }));
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(routesWithoutPolyline, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'property-spots',
    'property://spots',
    {
      title: `${initialConfig.property.hubName} Curated Spots`,
      description: 'All curated surrounding dining & lifestyle spots with Cantonese names, dishes, hours, and shuttle tips.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const cfg = loader.load();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(cfg.spots.map((s) => enrichSpot(cfg, s)), null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'property-blueprint',
    'property://blueprint',
    {
      title: 'Replicable Property App Design & Build Blueprint',
      description: 'Architecture, APP_CONFIG schema, and multi-agent replication guide.',
      mimeType: 'text/markdown',
    },
    async (uri) => {
      const md = loader.loadBlueprint() || '# Blueprint not found next to config.';
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'text/markdown',
            text: md,
          },
        ],
      };
    }
  );

  // ===========================================================================
  // PROMPTS
  // ===========================================================================

  server.registerPrompt(
    'plan_day_trip',
    {
      title: 'Plan a Shuttle-Synced Day Trip',
      description: 'Guides an agent to plan a complete Macau food & shuttle itinerary from the property hub.',
      argsSchema: {
        dayOfWeek: z.string().optional().describe('Day of week (e.g. "Saturday", "Wednesday")'),
        startTime: z.string().optional().describe('Start time in HH:MM (e.g. "10:00")'),
        vibe: z.string().optional().describe('Desired vibe, e.g. "local Cantonese street food", "luxury Cotai buffet", "relaxed café hopping"'),
      },
    },
    async ({ dayOfWeek, startTime, vibe }) => {
      const cfg = loader.load();
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Plan a practical shuttle-synced food & activity itinerary starting from ${cfg.property.hubName} (${cfg.property.hubLocalName}).
Day: ${dayOfWeek || 'today'} | Start time: ${startTime || 'now'} | Vibe: ${vibe || 'best local mix'}

Use the MCP tools (get_property_overview, search_spots, plan_itinerary, get_next_departures) to:
1. Pick the right shuttle line and exact departure time (respecting Mon–Fri vs weekend schedules).
2. Verify every recommended spot is open at arrival time.
3. Include Cantonese dish names (廣東話必食), nearest shuttle stop codes, walking minutes, YouTube preview links, and a clear return-shuttle / last-bus plan.`,
            },
          },
        ],
      };
    }
  );

  server.registerPrompt(
    'late_night_supper',
    {
      title: 'Plan a Late-Night Supper Run',
      description: 'Finds spots open late at night (宵夜) and checks whether shuttles are still running or a taxi is needed.',
      argsSchema: {
        startTime: z.string().optional().describe('Supper start time in HH:MM (default "21:00")'),
      },
    },
    async ({ startTime = '21:00' }) => {
      const cfg = loader.load();
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `I want to head out from ${cfg.property.hubName} around ${startTime} for Macau late-night supper (宵夜).
Use search_spots (with openAtTime="${startTime}") and get_next_departures to recommend open local supper spots with Cantonese dishes, exact addresses, and whether I can catch the last shuttle or should take a taxi.`,
            },
          },
        ],
      };
    }
  );

  return server;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const loader = createConfigLoader(args.config);
  const cfg = loader.load();

  if (args.http) {
    const httpServer = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

      if (url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            property: cfg.property.hubName,
            routes: cfg.routes.length,
            spots: cfg.spots.length,
          })
        );
        return;
      }

      if (url.pathname === '/mcp') {
        try {
          const mcpServer = buildMcpServer(loader);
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
        `[property-transit-lifestyle-mcp] Streamable HTTP listening at http://${args.host}:${args.port}/mcp (config: ${loader.configPath})`
      );
    });
  } else {
    const server = buildMcpServer(loader);
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error(
      `[property-transit-lifestyle-mcp] Stdio server ready for ${cfg.property.hubName} (${cfg.routes.length} routes, ${cfg.spots.length} spots)`
    );
  }
}

main().catch((err) => {
  console.error('[MCP Fatal]', err);
  process.exit(1);
});
