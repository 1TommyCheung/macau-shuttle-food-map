#!/usr/bin/env node
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

import { createConfigLoader } from './lib/config-loader.mjs';
import { exportMapSnapshot, saveConfig } from './lib/config-writer.mjs';
import {
  DAY_LABELS,
  checkSpotOpen,
  formatMinutesAsHHMM,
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
  findNearestStop,
  haversineMeters,
  planItinerary,
} from './lib/planner.mjs';
import {
  fetchOsrmEncodedPolyline,
  geocodePlace,
  researchPlace,
  slugifyId,
  verifyImageUrl,
  verifyYoutubeVideo,
} from './lib/research.mjs';

function parseCliArgs(argv) {
  const args = {
    config: null,
    http: false,
    port: 3100,
    host: '127.0.0.1',
    readonly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config' && argv[i + 1]) args.config = argv[++i];
    else if (a === '--http') args.http = true;
    else if (a === '--readonly') args.readonly = true;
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

function buildSchemaGuide(cfg, configPath, readOnly) {
  const categories = [...new Set(cfg.spots.map((s) => s.category || 'general'))].sort();
  return {
    howTheMapWorks: {
      architecture:
        'Zero-backend, single-file interactive HTML explorer. All property data lives in one APP_CONFIG object delimited by // BEGIN APP_CONFIG and // END APP_CONFIG inside the HTML file (or a standalone JSON config).',
      configPath,
      readOnlyMode: readOnly,
      liveSync:
        'Whenever an agent edits spots, videos, routes, or plans via MCP authoring tools, APP_CONFIG is atomically verified (Node vm.Script syntax check) and written back to disk. Reloading the web app immediately displays the new spots, routes, videos, and Plans tab overlays.',
      mapLayers: [
        'Shuttle routes (pre-baked OSRM road-snapped polylines + numbered stop markers)',
        'Curated food & lifestyle spots (filterable by zone/route, with detail modals, YouTube facades & Passport stamps)',
        'Saved Day Plans (numbered sequential markers + dashed itinerary route overlay synced to the Plans sidebar tab)',
        'Landmarks, bridges & transit overlays + Esri Travel/Street/Satellite basemap switcher + Live GPS HUD',
      ],
    },
    currentPropertyContext: {
      hubName: cfg.property.hubName,
      hubLocalName: cfg.property.hubLocalName,
      timeZone: cfg.locale.timeZone,
      mapsRegion: cfg.locale.mapsRegion,
      validZones: cfg.zones,
      validRouteIds: cfg.routes.map((r) => ({ id: r.id, name: r.name, localName: r.localName })),
      existingCategories: categories,
      counts: {
        routes: cfg.routes.length,
        spots: cfg.spots.length,
        videos: (cfg.videos || []).length,
        plans: (cfg.plans || []).length,
      },
    },
    schemas: {
      spot: {
        required: ['name', 'coords (or address for auto-geocoding)'],
        fields: {
          id: 'kebab-case slug (auto-generated from name if omitted)',
          name: 'English/display name',
          cn: 'Local Cantonese/Chinese name (e.g. 武三廣潮福粉麵食館)',
          emoji: 'Single emoji pin icon (e.g. 🍜, ☕, 🍽️)',
          zone: `One of: ${cfg.zones.map((z) => z.id).join(', ')}`,
          zoneLabel: 'Human-readable zone label',
          busRoute: `Preferred shuttle route ID (${cfg.routes.map((r) => r.id).join(', ')})`,
          category: 'noodles | street-food | buffet | bakery | cafe | dining | brunch | fine-dining | sight | walk',
          rating: 'Number 0..5',
          isNew: 'Boolean — shows NEW badge on card',
          coords: '[latitude, longitude] in WGS-84',
          address: 'Street address',
          hours: 'Human-readable hours, e.g. "Daily 11:00 – 22:00 (Closed Wed)"',
          shuttleTip: 'How to reach from property shuttle (auto-computed if omitted)',
          description: 'Concise description of what makes this spot special',
          dishes: 'Array of signature dishes (include Cantonese names where relevant)',
          image: 'Verified HTTP 200 image URL',
          videoId: 'Verified embeddable YouTube video ID or null',
        },
      },
      plan: {
        description:
          'Custom multi-step itinerary displayed in the web app Plans tab and drawn as a numbered dashed route overlay on the Leaflet map.',
        stepTypes: ['lunch', 'walk', 'coffee', 'dinner', 'breakfast', 'brunch', 'snack', 'sight', 'activity'],
        fields: {
          id: 'kebab-case slug (auto-generated from title if omitted)',
          title: 'Plan title',
          summary: '1–2 sentence overview',
          dayOfWeek: 'Mon..Sun (defaults to today in destination timezone)',
          startTime: 'HH:MM start time for outbound shuttle sync',
          color: 'Hex accent color for map markers/route (default #4F46E5)',
          steps:
            'Ordered array of steps. Each step can reference an existing spotId OR specify a custom location with coords / locationQuery (auto-geocoded).',
        },
      },
    },
    recommendedAgentWorkflows: {
      researchAndAddNewSpot: [
        '1. Call research_place with query (and optional videoId/imageUrl) to geocode, check duplicates, compute nearest shuttle stop, and verify media.',
        '2. Review possibleDuplicates and nearestShuttleStop.',
        '3. Call upsert_spot to save the verified place onto the live map (and optionally upsert_video if adding to the Video Guide).',
      ],
      createAndPublishCustomPlan: [
        '1. Call search_spots / research_place to pick existing curated spots and/or research new scenic walk/coffee/dining locations.',
        '2. Call save_plan with your ordered steps (lunch, walk, dinner, coffee, etc.) — the server automatically verifies spot opening hours, geocodes custom walk locations, computes walking/taxi notes, and syncs outbound & return shuttles.',
        '3. The web app Plans tab and map overlay update immediately!',
      ],
    },
  };
}

export function buildMcpServer(loader, { readOnly = false } = {}) {
  const initialConfig = loader.load();
  const server = new McpServer({
    name: 'property-transit-lifestyle-mcp',
    version: '2.0.0',
  });

  function cloneConfig() {
    return structuredClone(loader.load());
  }

  function persistConfig(nextCfg) {
    const res = saveConfig(loader.configPath, nextCfg);
    loader.invalidate();
    return res;
  }

  // ===========================================================================
  // READ & PLANNING TOOLS (ALWAYS ENABLED)
  // ===========================================================================

  server.registerTool(
    'get_property_overview',
    {
      title: 'Get Property & Transit Overview',
      description:
        'Returns property hub metadata, destination timezone & current local time, available shuttle routes, filter zones, categories, total curated spots, videos, and saved plans.',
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
        readOnlyMode: readOnly,
        zones: cfg.zones,
        categories,
        totalSpots: cfg.spots.length,
        totalVideos: (cfg.videos || []).length,
        totalPlans: (cfg.plans || []).length,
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
    'get_map_schema_guide',
    {
      title: 'Get Map Architecture & Authoring Schema Guide',
      description:
        'Explains how the single-file interactive map works, its APP_CONFIG schema (spots, routes, videos, plans), valid zones/routes/categories for this property, and how agent edits update the web app.',
      inputSchema: {},
    },
    async () => {
      const cfg = loader.load();
      return jsonContent(buildSchemaGuide(cfg, loader.configPath, readOnly));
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
          .describe('Free-text keyword matching name, Cantonese name, dishes, address, or description.'),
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
          .describe('Optional 24h time in HH:MM to filter spots open at that time.'),
        openOnDay: z
          .string()
          .optional()
          .describe('Optional day of week (e.g. "Mon", "Wed", "Sun") used with openAtTime.'),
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
        spotId: z.string().describe('Unique spot ID slug (e.g. "mou-sam-taipa", "wai-kei-beef-offal").'),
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
      title: 'Auto-Generate Shuttle-Synced Itinerary',
      description:
        'Automatically builds an opening-hours-verified, geographically sequenced itinerary from existing curated spots, synced to weekday/weekend shuttle departures. Use save_plan to publish a customized itinerary to the live web app.',
      inputSchema: {
        startTime: z
          .string()
          .optional()
          .describe('Start time in 24h HH:MM (e.g. "10:00", "17:30"). Defaults to current destination time.'),
        dayOfWeek: z
          .string()
          .optional()
          .describe('Day of week (e.g. "Sat", "Wednesday", "Mon"). Defaults to today.'),
        durationHours: z
          .number()
          .min(1)
          .max(14)
          .optional()
          .describe('Target trip duration in hours (default 5).'),
        zones: z.array(z.string()).optional().describe('Optional zone filter array.'),
        categories: z.array(z.string()).optional().describe('Optional categories array.'),
        mustIncludeSpotIds: z.array(z.string()).optional().describe('Spot IDs to prioritize.'),
        excludeSpotIds: z.array(z.string()).optional().describe('Spot IDs to exclude.'),
        maxSpots: z.number().int().min(1).max(8).optional().describe('Max spots (default 4).'),
        pacing: z.enum(['relaxed', 'balanced', 'packed']).optional().describe('Trip pacing.'),
      },
    },
    async (args) => {
      const cfg = loader.load();
      return jsonContent(planItinerary(cfg, args));
    }
  );

  server.registerTool(
    'research_place',
    {
      title: 'Research New Place Before Visiting',
      description:
        'Researches a new restaurant, cafe, walk, or landmark before visiting: geocodes via OpenStreetMap Nominatim, checks for duplicates already on the map, finds the nearest shuttle stop and walking minutes, verifies optional cover image HTTP 200 and YouTube embeddability, and returns a ready-to-save draft payload for upsert_spot.',
      inputSchema: {
        query: z
          .string()
          .describe('Place name and/or street address to research (e.g. "Taipa Houses Museum" or "Rua do Cunha coffee Macau").'),
        region: z
          .string()
          .optional()
          .describe('Optional region/city suffix (defaults to property locale.mapsRegion).'),
        coords: z
          .tuple([z.number(), z.number()])
          .optional()
          .describe('Optional [lat, lng] if already known (skips Nominatim geocoding).'),
        suggestedName: z.string().optional().describe('Optional clean display name for the draft spot.'),
        category: z
          .string()
          .optional()
          .describe('Suggested category (e.g. "cafe", "noodles", "walk", "dining", "sight").'),
        imageUrl: z.string().url().optional().describe('Optional cover photo URL to verify HTTP 200.'),
        videoId: z.string().optional().describe('Optional YouTube video ID to verify oEmbed metadata & iframe embeddability.'),
      },
    },
    async (args) => {
      const cfg = loader.load();
      try {
        const report = await researchPlace(cfg, args);
        return jsonContent(report);
      } catch (err) {
        return jsonContent({ error: err.message });
      }
    }
  );

  server.registerTool(
    'list_plans',
    {
      title: 'List Saved Custom Day Plans',
      description:
        'Lists all saved custom itineraries currently published in APP_CONFIG.plans and visible in the web app Plans tab.',
      inputSchema: {},
    },
    async () => {
      const cfg = loader.load();
      const plans = cfg.plans || [];
      return jsonContent({
        count: plans.length,
        plans,
      });
    }
  );

  // ===========================================================================
  // MAP AUTHORING & PLAN PUBLISHING TOOLS (DISABLED IN --readonly MODE)
  // ===========================================================================

  if (!readOnly) {
    server.registerTool(
      'upsert_spot',
      {
        title: 'Add or Update Spot on Map',
        description:
          'Adds a new spot or updates an existing spot (matched by id) inside APP_CONFIG.spots and atomically saves the map HTML/JSON so the web app updates immediately. Auto-geocodes if coords are omitted and address is given, auto-computes nearest shuttleTip, and optionally verifies videoId/image.',
        inputSchema: {
          id: z.string().optional().describe('Unique kebab-case ID. Auto-generated from name if omitted.'),
          name: z.string().min(1).describe('Display name of the spot.'),
          cn: z.string().optional().describe('Local Cantonese/Chinese name.'),
          emoji: z.string().optional().describe('Pin emoji (default "📍").'),
          zone: z.string().optional().describe('Zone ID (auto-inferred from nearest shuttle if omitted).'),
          zoneLabel: z.string().optional().describe('Display label for the zone.'),
          busRoute: z.string().optional().describe('Preferred shuttle route ID (auto-inferred if omitted).'),
          category: z.string().optional().describe('Category (e.g. "cafe", "dining", "noodles", "walk", "sight").'),
          rating: z.number().min(0).max(5).optional().describe('Rating 0..5 (default 4.5).'),
          isNew: z.boolean().optional().describe('Highlight with NEW badge (default true for new spots).'),
          coords: z
            .tuple([z.number(), z.number()])
            .optional()
            .describe('[latitude, longitude] in WGS-84. If omitted, geocoded from address or name.'),
          address: z.string().optional().describe('Street address.'),
          hours: z.string().optional().describe('Opening hours string.'),
          shuttleTip: z.string().optional().describe('Shuttle directions (auto-computed if omitted).'),
          description: z.string().optional().describe('Short guide description.'),
          dishes: z.array(z.string()).optional().describe('Recommended dishes or highlights.'),
          image: z.string().optional().describe('Cover image URL.'),
          videoId: z.string().nullable().optional().describe('Embeddable YouTube video ID or null.'),
          verifyMedia: z
            .boolean()
            .optional()
            .describe('If true (default), verify image HTTP 200 and YouTube embeddability when provided.'),
        },
      },
      async (input) => {
        const cfg = cloneConfig();
        const warnings = [];
        const id = input.id ? slugifyId(input.id) : slugifyId(input.name);
        const existingIdx = cfg.spots.findIndex((s) => s.id === id);
        const existing = existingIdx >= 0 ? cfg.spots[existingIdx] : null;

        let coords = input.coords || existing?.coords || null;
        let resolvedAddress = input.address ?? existing?.address ?? '';
        if (!coords) {
          const geo = await geocodePlace(
            input.address || input.name,
            cfg.locale?.mapsRegion || ''
          );
          if (geo.candidates.length === 0) {
            return jsonContent({
              error: `Could not geocode "${input.address || input.name}". Provide explicit coords: [lat, lng].`,
            });
          }
          coords = geo.candidates[0].coords;
          if (!resolvedAddress) resolvedAddress = geo.candidates[0].displayName;
        }

        const nearestStop = findNearestStop(cfg, coords, input.busRoute || existing?.busRoute || null);
        const busRoute = input.busRoute || existing?.busRoute || nearestStop?.routeId || cfg.routes[0]?.id || '';
        const matchedZone =
          cfg.zones.find((z) => z.id === (input.zone || existing?.zone || busRoute)) ||
          cfg.zones.find((z) => z.id !== 'ALL') ||
          cfg.zones[0];

        const verifyMedia = input.verifyMedia !== false;
        let imageCheck = null;
        let videoCheck = null;
        if (verifyMedia) {
          if (input.image) {
            imageCheck = await verifyImageUrl(input.image);
            if (!imageCheck.ok) {
              warnings.push(`Cover image check failed (HTTP ${imageCheck.status || 'err'}): ${input.image}`);
            }
          }
          if (input.videoId) {
            videoCheck = await verifyYoutubeVideo(input.videoId);
            if (!videoCheck.embeddable) {
              warnings.push(
                `YouTube video "${input.videoId}" may not be embeddable (${videoCheck.reason || 'blocked'}).`
              );
            }
          }
        }

        const autoShuttleTip = nearestStop
          ? `Take ${nearestStop.routeName} to ${nearestStop.stopCode} (${nearestStop.stopName}), then ~${nearestStop.estimatedWalkMins}-min walk (${nearestStop.distanceMeters}m).`
          : `Reachable via shuttle or short taxi from ${cfg.property.hubName}.`;

        const mergedSpot = {
          id,
          name: input.name,
          cn: input.cn ?? existing?.cn ?? '',
          emoji: input.emoji ?? existing?.emoji ?? '📍',
          zone: input.zone ?? existing?.zone ?? matchedZone?.id ?? 'ALL',
          zoneLabel: input.zoneLabel ?? existing?.zoneLabel ?? matchedZone?.label ?? busRoute,
          busRoute,
          category: input.category ?? existing?.category ?? 'dining',
          rating: input.rating ?? existing?.rating ?? 4.5,
          isNew: input.isNew ?? existing?.isNew ?? true,
          coords,
          address: resolvedAddress,
          hours: input.hours ?? existing?.hours ?? 'Daily 11:00 – 22:00',
          shuttleTip: input.shuttleTip ?? existing?.shuttleTip ?? autoShuttleTip,
          description: input.description ?? existing?.description ?? '',
          dishes: input.dishes ?? existing?.dishes ?? [],
          image: input.image ?? existing?.image ?? '',
          videoId: input.videoId !== undefined ? input.videoId : existing?.videoId ?? null,
        };

        if (existingIdx >= 0) {
          cfg.spots[existingIdx] = mergedSpot;
        } else {
          cfg.spots.push(mergedSpot);
        }

        const saveInfo = persistConfig(cfg);
        return jsonContent({
          action: existingIdx >= 0 ? 'updated' : 'created',
          spot: enrichSpot(cfg, mergedSpot),
          mediaChecks: { imageCheck, videoCheck },
          warnings,
          saved: saveInfo,
        });
      }
    );

    server.registerTool(
      'remove_spot',
      {
        title: 'Remove Spot from Map',
        description:
          'Removes a spot by ID from APP_CONFIG.spots and atomically saves the map so the web app updates immediately.',
        inputSchema: {
          spotId: z.string().describe('ID of the spot to remove.'),
          removeLinkedVideos: z
            .boolean()
            .optional()
            .describe('If true, also remove entries in APP_CONFIG.videos referencing this spotId.'),
        },
      },
      async ({ spotId, removeLinkedVideos = false }) => {
        const cfg = cloneConfig();
        const idx = cfg.spots.findIndex((s) => s.id === spotId);
        if (idx === -1) {
          return jsonContent({ error: `Spot "${spotId}" not found.` });
        }

        const [removed] = cfg.spots.splice(idx, 1);
        let removedVideos = 0;
        if (removeLinkedVideos && Array.isArray(cfg.videos)) {
          const before = cfg.videos.length;
          cfg.videos = cfg.videos.filter((v) => v.spotId !== spotId);
          removedVideos = before - cfg.videos.length;
        }

        const saveInfo = persistConfig(cfg);
        return jsonContent({
          removed: { id: removed.id, name: removed.name },
          removedVideos,
          saved: saveInfo,
        });
      }
    );

    server.registerTool(
      'upsert_video',
      {
        title: 'Add or Update Curated YouTube Video',
        description:
          'Adds or updates a video in APP_CONFIG.videos (shown in the Videos tab). Automatically checks YouTube oEmbed metadata & iframe embeddability and fills missing title/channel.',
        inputSchema: {
          videoId: z.string().min(5).describe('YouTube video ID (e.g. "F9v6g1c_Ylw").'),
          title: z.string().optional().describe('Video title (auto-fetched via YouTube oEmbed if omitted).'),
          channel: z.string().optional().describe('Channel name (auto-fetched via YouTube oEmbed if omitted).'),
          spotId: z.string().nullable().optional().describe('Optional linked spotId.'),
          tag: z.string().optional().describe('Category tag pill (e.g. "Taipa Eats", "NEW Spot").'),
          allowUnverified: z
            .boolean()
            .optional()
            .describe('Set true to save even if YouTube embed check fails (default false).'),
        },
      },
      async ({ videoId, title, channel, spotId = null, tag = 'Featured Guide', allowUnverified = false }) => {
        const cfg = cloneConfig();
        const check = await verifyYoutubeVideo(videoId);
        if (!check.embeddable && !allowUnverified) {
          return jsonContent({
            error: `YouTube video "${videoId}" failed embeddability check (${check.reason || 'not embeddable'}). Pass allowUnverified: true to override.`,
            videoCheck: check,
          });
        }

        if (!Array.isArray(cfg.videos)) cfg.videos = [];
        const entry = {
          videoId: check.videoId,
          title: title || check.title || `YouTube Video (${check.videoId})`,
          channel: channel || check.channel || 'YouTube',
          spotId,
          tag,
        };

        const existingIdx = cfg.videos.findIndex((v) => v.videoId === check.videoId);
        if (existingIdx >= 0) {
          cfg.videos[existingIdx] = entry;
        } else {
          cfg.videos.unshift(entry);
        }

        const saveInfo = persistConfig(cfg);
        return jsonContent({
          action: existingIdx >= 0 ? 'updated' : 'created',
          video: entry,
          videoCheck: check,
          saved: saveInfo,
        });
      }
    );

    server.registerTool(
      'update_route',
      {
        title: 'Update Shuttle Route & Re-Bake Road Polyline',
        description:
          'Updates a shuttle route\'s notes, effectiveDate, departures, or stops inside APP_CONFIG.routes. When stops change (or rebakePolyline is true), automatically fetches a fresh road-snapped OSRM encoded polyline and bakes it into index.html.',
        inputSchema: {
          routeId: z.string().describe('Existing route ID to update (e.g. "T1", "C1", "M1").'),
          effectiveDate: z.string().optional().describe('Updated effective date label.'),
          notes: z.string().optional().describe('Updated route schedule/conditional-stop notes.'),
          departures: z
            .array(
              z.union([
                z.string(),
                z.object({
                  time: z.string(),
                  tag: z.string().optional(),
                  days: z.enum(['daily', 'weekday', 'weekend']).optional(),
                }),
              ])
            )
            .optional()
            .describe('Full replacement departures array.'),
          stops: z
            .array(
              z.object({
                code: z.string(),
                name: z.string(),
                cn: z.string().optional(),
                coords: z.tuple([z.number(), z.number()]),
                note: z.string().optional(),
              })
            )
            .optional()
            .describe('Full replacement ordered stops array.'),
          rebakePolyline: z
            .boolean()
            .optional()
            .describe('Re-fetch OSRM road geometry and bake into route.encodedPath (auto-true when stops change).'),
        },
      },
      async ({ routeId, effectiveDate, notes, departures, stops, rebakePolyline }) => {
        const cfg = cloneConfig();
        const route = cfg.routes.find((r) => r.id.toUpperCase() === routeId.toUpperCase());
        if (!route) {
          return jsonContent({
            error: `Route "${routeId}" not found. Available: ${cfg.routes.map((r) => r.id).join(', ')}`,
          });
        }

        if (effectiveDate !== undefined) route.effectiveDate = effectiveDate;
        if (notes !== undefined) route.notes = notes;
        if (departures !== undefined) route.departures = departures;
        if (stops !== undefined) route.stops = stops;

        let osrmResult = null;
        if (stops !== undefined || rebakePolyline) {
          osrmResult = await fetchOsrmEncodedPolyline(route.stops);
          if (osrmResult.ok) {
            route.encodedPath = osrmResult.encodedPath;
          }
        }

        const saveInfo = persistConfig(cfg);
        return jsonContent({
          updatedRoute: {
            id: route.id,
            name: route.name,
            effectiveDate: route.effectiveDate,
            stopCount: route.stops.length,
            departureCount: route.departures.length,
            routeDistanceKm: computeRouteDistanceKm(route),
          },
          osrmRebake: osrmResult,
          saved: saveInfo,
        });
      }
    );

    server.registerTool(
      'save_plan',
      {
        title: 'Create or Update Custom Day Plan on Map',
        description:
          'Independently creates and saves a custom multi-step plan (e.g., lunch + scenic walk in a good location + dinner with coffee) directly into APP_CONFIG.plans so the web app Plans tab and numbered Leaflet map route overlay update immediately. Supports both curated spotIds and custom/ad-hoc walk/sight locations (auto-geocoded if locationQuery is given), checks spot opening hours, computes inter-step walking/taxi notes, and syncs outbound & return shuttles.',
        inputSchema: {
          id: z.string().optional().describe('Optional plan ID slug (updates existing plan if matched; auto-generated from title if omitted).'),
          title: z.string().min(2).describe('Short descriptive title (e.g. "Taipa Lunch, Scenic Walk & Dinner + Coffee").'),
          summary: z.string().optional().describe('1–2 sentence overview of the day plan.'),
          dayOfWeek: z.string().optional().describe('Day of week (e.g. "Sun", "Saturday", "Wed"). Defaults to today.'),
          startTime: z.string().optional().describe('Planned departure time from hub in HH:MM (defaults to first step time minus 25m).'),
          color: z.string().optional().describe('Hex accent color for plan markers & dashed route (default "#4F46E5").'),
          createdBy: z.string().optional().describe('Author label shown on plan badge (default "AI Concierge MCP").'),
          outboundRouteId: z.string().optional().describe('Optional preferred outbound shuttle route ID.'),
          steps: z
            .array(
              z.object({
                title: z.string().optional().describe('Step title (auto-filled if spotId is provided).'),
                type: z
                  .enum(['lunch', 'walk', 'coffee', 'dinner', 'breakfast', 'brunch', 'snack', 'sight', 'activity'])
                  .optional()
                  .describe('Activity type pill.'),
                emoji: z.string().optional().describe('Emoji icon for the step.'),
                time: z.string().optional().describe('Start time in HH:MM (e.g. "12:00").'),
                endTime: z.string().optional().describe('Optional end time in HH:MM (e.g. "13:15").'),
                spotId: z.string().nullable().optional().describe('Optional ID of a curated spot in APP_CONFIG.spots.'),
                coords: z
                  .tuple([z.number(), z.number()])
                  .optional()
                  .describe('Explicit [lat, lng] for custom locations/walks.'),
                locationQuery: z
                  .string()
                  .optional()
                  .describe('Place/address query to auto-geocode via Nominatim if neither spotId nor coords is provided.'),
                note: z.string().optional().describe('What to order, see, or enjoy at this step.'),
                transitNote: z.string().optional().describe('Optional walk/shuttle transfer note (auto-computed if omitted).'),
              })
            )
            .min(1)
            .max(12)
            .describe('Ordered list of plan steps.'),
        },
      },
      async (input) => {
        const cfg = cloneConfig();
        const now = getDestinationNow(cfg.locale.timeZone);
        const dayIdx = parseDayOfWeek(input.dayOfWeek) ?? now.dayIndex;
        const dayLabel = DAY_LABELS[dayIdx];
        const warnings = [];

        const resolvedSteps = [];
        for (let i = 0; i < input.steps.length; i++) {
          const raw = input.steps[i];
          const spot = raw.spotId ? cfg.spots.find((s) => s.id === raw.spotId) : null;
          if (raw.spotId && !spot) {
            warnings.push(`Step ${i + 1}: spotId "${raw.spotId}" not found in map spots; treating as custom step.`);
          }

          let coords = raw.coords || spot?.coords || null;
          if (!coords && raw.locationQuery) {
            const geo = await geocodePlace(raw.locationQuery, cfg.locale?.mapsRegion || '');
            if (geo.candidates.length > 0) {
              coords = geo.candidates[0].coords;
            } else {
              warnings.push(`Step ${i + 1}: could not geocode "${raw.locationQuery}".`);
            }
          }

          if (!coords) {
            return jsonContent({
              error: `Step ${i + 1} ("${raw.title || raw.spotId || 'unnamed'}") has no coordinates. Provide a valid spotId, coords: [lat, lng], or locationQuery.`,
            });
          }

          const stepTitle =
            raw.title ||
            (spot ? `${spot.name}${spot.cn ? ` (${spot.cn})` : ''}` : `Stop ${i + 1}`);
          const stepEmoji =
            raw.emoji ||
            spot?.emoji ||
            ({
              lunch: '🍜',
              walk: '🌿',
              coffee: '☕',
              dinner: '🍽️',
              breakfast: '🥐',
              brunch: '🥂',
              snack: '🥟',
              sight: '🏛️',
              activity: '✨',
            }[raw.type] ||
              '📍');

          // Opening hours check if linked to curated spot and time is specified
          const stepStartMin = parseHHMM(raw.time);
          if (spot && stepStartMin !== null) {
            const openCheck = checkSpotOpen(spot.hours, dayIdx, stepStartMin);
            if (openCheck.isOpen === false) {
              warnings.push(`Step ${i + 1} (${spot.name}): ${openCheck.reason}`);
            }
          }

          // Compute transitNote from previous step or nearest shuttle stop if omitted
          let transitNote = raw.transitNote || '';
          if (!transitNote) {
            if (i === 0) {
              const ns = findNearestStop(cfg, coords, spot?.busRoute || input.outboundRouteId || null);
              transitNote = ns
                ? `~${ns.estimatedWalkMins}-min walk (${ns.distanceMeters}m) from ${ns.stopCode} ${ns.stopName}.`
                : `Start from ${cfg.property.hubName}.`;
            } else {
              const prev = resolvedSteps[i - 1];
              const dist = Math.round(
                haversineMeters(prev.coords[0], prev.coords[1], coords[0], coords[1])
              );
              if (dist <= 1300) {
                const walkMins = Math.max(2, Math.round(dist / 75));
                transitNote = `~${walkMins}-min walk (${dist}m) from Step ${i}.`;
              } else {
                const rideMins = Math.max(6, Math.round(dist / 350));
                transitNote = `~${rideMins}-min taxi or shuttle (${(dist / 1000).toFixed(1)} km) from Step ${i}.`;
              }
            }
          }

          resolvedSteps.push({
            order: i + 1,
            time: raw.time || '',
            endTime: raw.endTime || '',
            type: raw.type || (spot?.category === 'cafe' ? 'coffee' : 'activity'),
            emoji: stepEmoji,
            title: stepTitle,
            spotId: spot ? spot.id : null,
            coords,
            note:
              raw.note ||
              (spot?.dishes?.length ? `Try: ${spot.dishes.slice(0, 2).join(', ')}.` : spot?.description || ''),
            transitNote,
          });
        }

        // Sync outbound shuttle for Step 1
        const firstStep = resolvedSteps[0];
        const firstSpot = firstStep.spotId ? cfg.spots.find((s) => s.id === firstStep.spotId) : null;
        const firstNearestStop = findNearestStop(
          cfg,
          firstStep.coords,
          input.outboundRouteId || firstSpot?.busRoute || null
        );
        const outboundRoute =
          cfg.routes.find((r) => r.id === (input.outboundRouteId || firstNearestStop?.routeId)) ||
          cfg.routes[0];

        const firstStepMin = parseHHMM(firstStep.time);
        const desiredDepartMin =
          parseHHMM(input.startTime) ??
          (firstStepMin !== null ? Math.max(0, firstStepMin - 30) : now.minutesOfDay);

        let outboundShuttle = null;
        if (outboundRoute) {
          const depInfo = getUpcomingDepartures(outboundRoute, {
            timeZone: cfg.locale.timeZone,
            dayOfWeek: dayLabel,
            atTime: formatMinutesAsHHMM(Math.max(0, desiredDepartMin - 15)),
            count: 3,
          });
          const todayDep = depInfo.upcoming.find((u) => u.dayOffset === 0);
          if (todayDep) {
            outboundShuttle = {
              routeId: outboundRoute.id,
              departureTime: todayDep.label,
              note: firstNearestStop
                ? `Catch ${outboundRoute.name} (${todayDep.label}) from ${cfg.property.hubName} to ${firstNearestStop.stopCode} ${firstNearestStop.stopName} (~${firstNearestStop.estimatedWalkMins}-min walk to Step 1).`
                : `Catch ${outboundRoute.name} (${todayDep.label}) from ${cfg.property.hubName}.`,
            };
          } else {
            warnings.push(
              `No ${outboundRoute.name} departures remaining on ${dayLabel} near ${formatMinutesAsHHMM(desiredDepartMin)}; recommend taxi from ${cfg.property.hubName}.`
            );
            outboundShuttle = {
              routeId: outboundRoute.id,
              departureTime: 'Taxi / Walk',
              note: `After last ${outboundRoute.name} bus (${depInfo.lastBusOfDay || 'N/A'}). Take a taxi from ${cfg.property.hubName}.`,
            };
          }
        }

        // Sync return shuttle for last step
        const lastStep = resolvedSteps[resolvedSteps.length - 1];
        const lastSpot = lastStep.spotId ? cfg.spots.find((s) => s.id === lastStep.spotId) : null;
        const lastNearestStop = findNearestStop(cfg, lastStep.coords, lastSpot?.busRoute || null);
        const returnRoute =
          cfg.routes.find((r) => r.id === lastNearestStop?.routeId) || outboundRoute;

        let returnShuttle = null;
        if (returnRoute) {
          const endMin = parseHHMM(lastStep.endTime) ?? parseHHMM(lastStep.time);
          const running = returnRoute.departures
            .map(normalizeDeparture)
            .filter((d) => d.minutes !== null && isDepartureActiveOnDay(d, dayIdx));
          const lastBus = running[running.length - 1] || null;
          const nextReturn = endMin !== null ? running.find((d) => d.minutes >= endMin - 10) : lastBus;

          if (nextReturn) {
            returnShuttle = {
              routeId: returnRoute.id,
              lastBus: lastBus?.label || null,
              note: lastNearestStop
                ? `Return via ${returnRoute.name} from ${lastNearestStop.stopCode} ${lastNearestStop.stopName} (suggested hub cycle: ${nextReturn.label}; last bus ${lastBus?.label || 'N/A'}).`
                : `Return via ${returnRoute.name} (last bus ${lastBus?.label || 'N/A'}).`,
            };
          } else {
            warnings.push(
              `Last step finishes around ${lastStep.endTime || lastStep.time}, after the last ${returnRoute.name} departure (${lastBus?.label || 'N/A'}). Plan to return by taxi.`
            );
            returnShuttle = {
              routeId: returnRoute.id,
              lastBus: lastBus?.label || null,
              note: `Finishes after the last ${returnRoute.name} bus (${lastBus?.label || 'N/A'}). Take a taxi back to ${cfg.property.hubName}.`,
            };
          }
        }

        const planId = input.id ? slugifyId(input.id, 'plan') : slugifyId(input.title, 'plan');
        const planRecord = {
          id: planId,
          title: input.title,
          summary:
            input.summary ||
            `${resolvedSteps.length}-stop custom itinerary (${resolvedSteps.map((s) => s.type).join(' → ')}).`,
          dayOfWeek: dayLabel,
          createdAt: now.isoDate,
          createdBy: input.createdBy || 'AI Concierge MCP',
          color: input.color || '#4F46E5',
          outboundShuttle,
          returnShuttle,
          steps: resolvedSteps,
        };

        if (!Array.isArray(cfg.plans)) cfg.plans = [];
        const existingIdx = cfg.plans.findIndex((p) => p.id === planId);
        if (existingIdx >= 0) {
          cfg.plans.splice(existingIdx, 1);
        }
        // Place newest/updated plan first so it is featured immediately in the web app
        cfg.plans.unshift(planRecord);

        const saveInfo = persistConfig(cfg);
        return jsonContent({
          action: existingIdx >= 0 ? 'updated' : 'created',
          plan: planRecord,
          warnings,
          saved: saveInfo,
        });
      }
    );

    server.registerTool(
      'delete_plan',
      {
        title: 'Delete Saved Day Plan',
        description:
          'Deletes a saved plan by ID from APP_CONFIG.plans and saves the map so the web app Plans tab updates immediately.',
        inputSchema: {
          planId: z.string().describe('ID of the plan to remove.'),
        },
      },
      async ({ planId }) => {
        const cfg = cloneConfig();
        if (!Array.isArray(cfg.plans)) {
          return jsonContent({ error: `Plan "${planId}" not found.` });
        }
        const idx = cfg.plans.findIndex((p) => p.id === planId);
        if (idx === -1) {
          return jsonContent({
            error: `Plan "${planId}" not found. Available: ${cfg.plans.map((p) => p.id).join(', ')}`,
          });
        }
        const [removed] = cfg.plans.splice(idx, 1);
        const saveInfo = persistConfig(cfg);
        return jsonContent({
          removed: { id: removed.id, title: removed.title },
          saved: saveInfo,
        });
      }
    );

    server.registerTool(
      'export_map_snapshot',
      {
        title: 'Export Standalone Map Snapshot',
        description:
          'Saves a self-contained HTML (or JSON) snapshot of the current map (including all spots, routes, videos, and saved plans) under snapshots/ for sharing, archiving, or deployment.',
        inputSchema: {
          filename: z
            .string()
            .optional()
            .describe('Optional snapshot filename (e.g. "weekend-food-plan.html"). Defaults to <hub>-YYYY-MM-DD.html.'),
          format: z
            .enum(['html', 'json'])
            .optional()
            .describe('Snapshot format: standalone "html" (default) or raw "json" config.'),
        },
      },
      async ({ filename, format = 'html' }) => {
        const cfg = loader.load();
        try {
          const result = exportMapSnapshot(loader.configPath, { filename, format }, cfg);
          return jsonContent(result);
        } catch (err) {
          return jsonContent({ error: err.message });
        }
      }
    );
  }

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
    'property-plans',
    'property://plans',
    {
      title: `${initialConfig.property.hubName} Saved Day Plans`,
      description: 'All saved custom plans published to the web app Plans tab and map overlay.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const cfg = loader.load();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(cfg.plans || [], null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'property-schema',
    'property://schema',
    {
      title: 'Map Architecture & APP_CONFIG Authoring Guide',
      description: 'Complete guide explaining how the map works and how agents safely edit spots, routes, videos, and plans.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const cfg = loader.load();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(buildSchemaGuide(cfg, loader.configPath, readOnly), null, 2),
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
    'create_custom_day_plan',
    {
      title: 'Create & Publish a Custom Day Plan to the Map',
      description:
        'Guides an agent to independently design a multi-step day plan (e.g. lunch + scenic walk + dinner with coffee) and publish it directly to the web app via save_plan.',
      argsSchema: {
        request: z
          .string()
          .optional()
          .describe('User goal, e.g. "nice lunch, a scenic walk in a good location, and a nice dinner with coffee"'),
        dayOfWeek: z.string().optional().describe('Target day of week (e.g. "Sun", "Friday").'),
        startTime: z.string().optional().describe('Desired start time in HH:MM (e.g. "11:30").'),
      },
    },
    async ({ request, dayOfWeek, startTime }) => {
      const cfg = loader.load();
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Create a personalized day plan from ${cfg.property.hubName} and publish it straight onto the interactive map!
User request: ${request || 'a nice lunch, a scenic walk in a great location, and a nice dinner with coffee'}
Day: ${dayOfWeek || 'today'} | Start time: ${startTime || '11:30'}

Workflow:
1. Call get_map_schema_guide and search_spots to inspect existing curated spots and shuttle routes.
2. If the plan includes scenic walks or new places not yet on the map, call research_place to geocode them and check proximity to shuttle stops.
3. Call save_plan with an ordered, realistic schedule (times, emojis, spotIds or researched coords, dish/activity notes). The tool automatically verifies opening hours, computes walking/taxi notes, syncs outbound/return shuttles, and updates the web app Plans tab & numbered map overlay!
4. Summarize the published plan and any warnings for the user.`,
            },
          },
        ],
      };
    }
  );

  server.registerPrompt(
    'research_and_add_place',
    {
      title: 'Research a New Place & Add It to the Map',
      description:
        'Guides an agent to research a new restaurant, cafe, or sight before visiting, check duplicates and shuttle access, and save it to the live map.',
      argsSchema: {
        placeQuery: z.string().describe('Name or address of the new place to research.'),
        notes: z.string().optional().describe('Optional dishes, Cantonese name, hours, or YouTube video ID.'),
      },
    },
    async ({ placeQuery, notes }) => {
      const cfg = loader.load();
      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Research "${placeQuery}" near ${cfg.property.hubName} before visiting and add it to the interactive map if it is not a duplicate.
Extra notes: ${notes || 'None'}

Workflow:
1. Call get_map_schema_guide to see valid zones, routes, and categories.
2. Call research_place with query="${placeQuery}" to geocode coordinates, detect duplicates, compute the nearest shuttle stop + walk time, and verify any image/YouTube links.
3. Present the findings and call upsert_spot to save the verified spot onto the map (and upsert_video if a verified YouTube video was found).`,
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
        const liveCfg = loader.load();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            property: liveCfg.property.hubName,
            readOnly: args.readonly,
            routes: liveCfg.routes.length,
            spots: liveCfg.spots.length,
            plans: (liveCfg.plans || []).length,
          })
        );
        return;
      }

      if (url.pathname === '/mcp') {
        try {
          const mcpServer = buildMcpServer(loader, { readOnly: args.readonly });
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
        `[property-transit-lifestyle-mcp] Streamable HTTP listening at http://${args.host}:${args.port}/mcp (config: ${loader.configPath}, readOnly: ${args.readonly})`
      );
    });
  } else {
    const server = buildMcpServer(loader, { readOnly: args.readonly });
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error(
      `[property-transit-lifestyle-mcp] Stdio server ready for ${cfg.property.hubName} (${cfg.routes.length} routes, ${cfg.spots.length} spots, ${(cfg.plans || []).length} plans, readOnly: ${args.readonly})`
    );
  }
}

main().catch((err) => {
  console.error('[MCP Fatal]', err);
  process.exit(1);
});
