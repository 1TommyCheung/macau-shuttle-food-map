# Replicable Design & Build Blueprint: Property Transit & Lifestyle Explorer Web App

This blueprint documents the architecture, engineering patterns, data contract (`APP_CONFIG`), and multi-agent replication workflow extracted and perfected from the **One Oasis Macau Shuttle & Food Adventure** reference app ([`Macau_Shuttle_&_Food_Adventure_Map.html`](file:///home/antigravity/Macau_Shuttle_&_Food_Adventure_Map.html)).

Use this guide to replicate the same mobile-first interactive experience for **any luxury condominium, apartment residence, serviced residence, resort loop, or neighborhood hub**—in any city, with any number of shuttle/transit routes and curated surrounding activities (dining, cafés, parks, beaches, wellness, shopping, nightlife)—with **zero backend servers and \$0 hosting costs**.

---

## 1. Core Product Concept

Residents and guests at a condominium or resort face two fragmented experiences: private shuttle schedules live in static PDFs or lobby noticeboards, while surrounding neighborhood highlights live scattered across Xiaohongshu, Instagram, Google Maps, and YouTube. This app merges both into a **single-file, mobile-first interactive web app**:

1. **Property Transit Utility:** Pre-baked street-following shuttle routes, curb-calibrated pickup bays, a timezone-locked and weekday-aware live departure countdown banner, interactive stop popups, and a constant-speed animated shuttle preview.
2. **Surrounding Lifestyle & Media Discovery:** Curated nearby spots (food, cafés, wellness, parks, beaches, shopping) mapped directly to the nearest shuttle stop with 1-sentence transit directions, highlights, hours, Google Maps deep-links, and click-to-play YouTube video previews.
3. **Field Usability & Gamification:** Live GPS tracking (`watchPosition`) with a "Nearest Shuttle Stop & Nearest Spot" Haversine HUD, smart auto-follow pause on map drag, and a `localStorage`-persisted **Explorer Passport** with percentage-scaled ranks and safe two-tap reset.

---

## 2. Architecture Decision: Config-Driven Engine vs. Pre-Baked Deployment

When an AI agent generates property-specific deployments from this blueprint, a key question arises: *should the agent hardcode property details throughout HTML/JS for speed, or keep the engine config-driven?*

### Performance & Engineering Analysis

| Dimension | Hardcoded Throughout HTML/JS | Purely Runtime-Fetched Config | **Hybrid: Config-Driven Engine + Pre-Baked Assets (Recommended)** |
| :--- | :--- | :--- | :--- |
| **Runtime Speed** | Instant DOM parse | ~1–2 ms JS config render + 300–1500 ms live OSRM API delay | **~1–2 ms JS config render + 0 ms routing delay** |
| **Network Reliability** | Depends on external APIs if routes aren't baked | Breaks or throttles when public OSRM demo rate-limits | **Zero runtime routing API dependency** (routes pre-baked as ~5 KB encoded polylines) |
| **AI Agent Replication Safety** | High risk: agent must edit 15+ scattered HTML/JS places (easy to break counts, colors, IDs, handlers) | Clean config edits, but still relies on live external APIs | **Safest:** Agent replaces **only** `APP_CONFIG` between `BEGIN APP_CONFIG` and `END APP_CONFIG`; engine stays untouched |
| **Maintainability** | Adding 1 route or spot requires editing CSS, tabs, chips, modals, and JS arrays | Single object edit | **Single object edit** (counts, colors, chips, filters, ranks auto-scale) |

### Why the Hybrid Model Wins
* **Rendering 3–10 routes and 15–50 spots from `APP_CONFIG` takes < 2 ms** on a modern smartphone—imperceptible compared to map tiles (150–400 ms), fonts, and photos. Hardcoding HTML lists saves negligible time while dramatically increasing the chance of mismatched totals, broken route toggles, or stale event handlers when replicated by another agent.
* **Where build/agent-time pre-baking *does* yield huge wins:**
  1. **Pre-baking OSRM road geometry (`encodedPath`)** eliminates all runtime calls to `router.project-osrm.org`, removing 300–1500 ms latency and third-party demo rate-limit failures. Full-resolution polylines compress to ~1.4–2.3 KB per route (~5.4 KB total for 3 routes).
  2. **Pre-verifying media at build time** (checking YouTube oEmbed + embeddability and HTTP 200 on cover images) prevents broken players and dead photos in production.
  3. **Click-to-play YouTube facades** avoid mounting 6+ heavy YouTube iframes on initial page load, saving megabytes of mobile bandwidth.
  4. *(Optional future optimization)* For ultra-low-bandwidth deployments, Tailwind's CDN script (~110 KB JIT compiler) can be replaced in a build step with purged static CSS—while keeping single-file zero-build editing as the default.

---

## 3. Dependency Transparency (What Runs Locally vs. Online)

Even though the app requires **no backend server of your own**, it uses select client-side public endpoints. Be aware of what runs 100% inside the HTML file vs. what loads from the internet:

| Feature / Layer | Runtime Source | Self-Contained? | Resilience / Notes |
| :--- | :--- | :--- | :--- |
| **App Engine, Schedules, POIs, Passport** | Inline in `.html` + `localStorage` | **100% Local** | Works offline once loaded; no login or database needed. |
| **Road-Following Shuttle Routes** | Pre-baked Google Encoded Polylines (`encodedPath`) | **100% Local** | Generated at build time from OSRM. Live OSRM (`router.project-osrm.org`) is **only** a fallback for un-baked routes, cached in `localStorage`. |
| **Interactive Map Tiles** | Esri ArcGIS (`World_Topo_Map`, `World_Street_Map`, `World_Imagery`) | Online | Free, keyless, works in iframes/webviews without OSM referrer blocks. |
| **UI Libraries & Fonts** | Tailwind CDN, Leaflet `1.9.4` (unpkg), Font Awesome (cdnjs), Google Fonts | Online | Standard public CDNs; can be self-hosted or inlined if air-gapped. |
| **Spot Cover Photos** | Unsplash / CDN image URLs (`loading="lazy"`) | Online | Verified HTTP 200 at build time; swap for property-owned CDN assets if preferred. |
| **Video Previews** | YouTube Thumbnails (`i.ytimg.com`) + `youtube-nocookie.com/embed` on click | Online (On-Demand) | Zero iframes loaded on startup; `referrerpolicy="strict-origin-when-cross-origin"` prevents Error 153; direct YouTube link always shown. |
| **Live GPS** | Browser Geolocation API (`watchPosition`) | On-Device | Requires **HTTPS** on mobile Safari/Chrome (blocked on `http://` or `file://`). |

---

## 4. Canonical `APP_CONFIG` Data Contract

To replicate this app for a **new condo, apartment, resort, or city**, an agent or developer only needs to replace the single `APP_CONFIG` object delimited by `// BEGIN APP_CONFIG` and `// END APP_CONFIG`. The engine dynamically derives:
* Header branding, CSS theme variables (`--brand-primary`, `--brand-accent`, `--map-bg`), and `<title>`
* Live countdown chips, timezone clock, and day-of-week schedule filtering
* Zone filter pills, map layer toggles, quick-zoom buttons, and landmark overlays
* Route colors (via inline hex styles—no Tailwind config edits required)
* Passport totals (`count / total`) and percentage-based achievement ranks

### Full `APP_CONFIG` Schema

```js
const APP_CONFIG = {
  property: {
    title: 'Property Shuttle & Lifestyle Explorer',
    browserTitle: 'Property Name — Transit & Local Guide',
    subtitle: 'Interactive Map • Shuttle Routes • Eat, Play & Watch Guide',
    icon: '🏙️',
    hubName: 'The Residences',
    hubLocalName: '本地名稱',
    hubReturnLabel: 'The Residences Lobby',
    countdownHeader: 'Next Resident Shuttle',
    directionsHeader: 'How to reach from The Residences',
    storageKey: 'property_slug_passport_v1', // Unique per property
    theme: {
      primary: '#1E3A5F',  // Header & active tab color
      accent: '#C89B3C',   // Highlight accent
      mapBg: '#cde6f5',    // Canvas background while tiles load
    },
  },

  locale: {
    timeZone: 'Asia/Macau',    // Valid IANA timezone (e.g. 'Asia/Singapore', 'Asia/Tokyo')
    timeZoneLabel: 'Macau',    // Short unambiguous clock suffix (avoid 'HKT' for Macau, etc.)
    mapsRegion: 'Macau',       // Appended to Google Maps deep-link searches
  },

  ui: {
    spotsTabLabel: 'Explore',          // e.g. 'Food Spots', 'Nearby', 'Activities'
    routesTabLabel: 'Shuttle',
    videosTabLabel: 'Videos',
    passportTabLabel: 'Passport',
    videoSectionTitle: 'Neighborhood TV',
    videoSectionSubtitle: 'Watch local tours & jump straight to each spot on the map.',
    spotsToggleLabel: '✨ Spots',
    landmarksToggleLabel: '🏛️ Sights',
    spotSingular: 'spot',
    spotPlural: 'spots',
    dishesLabel: 'Highlights',         // e.g. 'Must-Try Dishes' or 'Top Highlights'
    passportTitle: 'Resident Explorer Passport',
    passportPrompt: 'Tap any spot and hit <strong>"Stamp Passport"</strong> as you explore!',
    passportRanks: [                   // Auto-scales to any number of spots!
      { minPct: 0,  title: 'New Resident 🗝️' },
      { minPct: 25, title: 'Neighborhood Regular ☕' },
      { minPct: 50, title: 'Shuttle Insider 🚌' },
      { minPct: 80, title: 'Grand Local Connoisseur 👑' },
    ],
  },

  map: {
    defaultCenter: [22.155, 113.556],  // [lat, lng] in WGS-84
    defaultZoom: 13,
    quickZones: [
      { id: 'ALL', label: '🗺️ Full Area', textColor: '#334155', center: [22.158, 113.555], zoom: 13 },
      { id: 'HUB', label: '🏡 Property Hub', textColor: '#0f766e', center: [22.1268, 113.5562], zoom: 16 },
    ],
    landmarks: {
      districts:    [{ label: 'DISTRICT NAME', coords: [22.1985, 113.5435] }],
      bridges:      [{ label: '🌉 Bridge Name', coords: [22.1725, 113.5395] }],
      sights:       [{ name: 'Iconic Sight', emoji: '🏛️', coords: [22.1975, 113.5409] }],
      transitLines: [{ name: 'Metro / LRT Line 🚝', color: '#10b981', path: [[22.1636, 113.5504], [22.1566, 113.5515]] }],
    },
  },

  zones: [
    { id: 'ALL', label: 'All Areas' },
    { id: 'R1',  label: '🚌 R1 Downtown' },
    { id: 'WALK', label: '🌿 Walking Distance' },
  ],

  routes: [
    {
      id: 'R1',
      shortLabel: 'R1 Downtown',
      name: 'R1 Downtown Express',
      localName: 'R1 市中心線',
      color: '#0D9488',                // Any hex color works automatically
      effectiveDate: '2026/09/01',
      notes: 'Operating rules, weekend stops, or express notes...',
      // Pre-baked OSRM precision-5 encoded polyline (JSON-escaped!)
      encodedPath: '...',
      departures: [
        '07:30',                                           // Shorthand = runs daily
        { time: '08:00', tag: 'EXP-1', days: 'weekday' },  // Mon–Fri only (skipped Sat/Sun!)
        { time: '10:00', tag: 'WKND',  days: 'weekend' },  // Sat–Sun only
        { time: '21:30', tag: 'LATE',  days: 'daily' },    // Tagged daily trip
      ],
      stops: [
        {
          code: 'R1',
          name: 'Property Main Lobby (North Bay)',
          cn: '物業主大堂 (北側上客區)',
          coords: [22.12815, 113.55737],
          note: 'Optional conditional stop note (e.g. After 10:00)',
        },
      ],
    },
  ],

  spots: [
    {
      id: 'unique-slug',
      name: 'Spot or Restaurant Name',
      cn: 'Local Language Name',
      emoji: '☕',
      category: 'cafe',               // dining | bakery | cafe | wellness | park | beach | shopping | nightlife
      isNew: true,                    // Optional NEW ribbon
      zone: 'R1',                     // Matches zones[].id
      zoneLabel: 'Downtown • R1',
      rating: '4.7',
      coords: [22.19660, 113.53960],
      shuttleTip: 'Take R1 to Stop R4, then walk 5 minutes north.',
      busRoute: 'R1',                 // Links "Show Bus Route" button (optional)
      address: 'Full street address',
      hours: 'Daily 08:00 – 21:00',
      dishes: ['Highlight 1', 'Highlight 2', 'Highlight 3'],
      description: 'Short, punchy editorial description.',
      image: 'https://...',           // Verified HTTP 200 cover photo
      videoId: 'YOUTUBE_ID',          // Verified embeddable 11-char YouTube ID (optional)
      videoTitle: 'Featured video title',
    },
  ],

  videos: [
    {
      videoId: 'YOUTUBE_ID',
      title: 'Video Title',
      channel: 'Creator Name',
      spotId: 'unique-slug',          // Links "Spot 📍" button to detail modal
      tag: 'Neighborhood • Route',
    },
  ],

  plans: [                            // Saved custom day plans (also published via MCP `save_plan`)
    {
      id: 'unique-plan-slug',
      title: 'Lunch, Scenic Walk & Dinner + Coffee',
      summary: '1–2 sentence overview of the custom itinerary.',
      dayOfWeek: 'Sun',
      createdAt: '2026-12-20',
      createdBy: 'AI Concierge MCP',
      color: '#4F46E5',               // Accent color for numbered 1..N markers & dashed route
      outboundShuttle: { routeId: 'R1', departureTime: '11:30', note: 'Catch R1 to Stop 2.' },
      returnShuttle: { routeId: 'R1', lastBus: '21:30', note: 'Return via R1; last bus 21:30.' },
      steps: [
        {
          order: 1,
          time: '12:00',
          endTime: '13:00',
          type: 'lunch',              // lunch | walk | coffee | dinner | sight | snack | activity
          emoji: '🍜',
          title: 'Lunch: Local Favorite',
          spotId: 'unique-slug',      // Links "Details & Video" modal (or null for ad-hoc walks)
          coords: [LAT, LNG],
          note: 'What to order or see.',
          transitNote: '5-min walk from R1 Stop 2.',
        },
      ],
    },
  ],
};
```

---

## 5. Key Engineering Patterns Baked Into the Engine

1. **Pre-Baked Encoded Polylines + Cached OSRM Fallback:**
   * If `route.encodedPath` is present, a 20-line `decodePolyline()` helper decodes full street-level geometry synchronously in < 2 ms with **zero external routing calls**.
   * If a route omits `encodedPath` (e.g., during rapid prototyping), the engine draws straight stop-to-stop lines immediately, queries OSRM once, and caches the encoded polyline in `localStorage` so subsequent loads stay instant.
   * All routes render with a **dual-stroke white casing** underneath the colored polyline so overlapping corridors remain readable over street labels and satellite imagery.

2. **Timezone-Locked, Weekday-Aware Schedule Engine (Zero DOM Thrashing):**
   * Uses `Intl.DateTimeFormat('en-US', { timeZone, weekday, hour, minute, second, hourCycle: 'h23' })` to lock both clock and day-of-week to the property's city regardless of where the traveler is viewing the app.
   * Skips `days: 'weekday'` trips on Sat/Sun (and strikes them through with a `Mon–Fri` label in the timetable). On Friday night after the last departure, rollover scans **tomorrow's** day-of-week (Saturday) rather than assuming every day shares the same first bus.
   * Countdown banner buttons are created **once** on startup; the 1-second timer updates only text nodes and urgency classes (`<= 600 s` amber pulse) so mobile taps and keyboard focus are never disrupted.
   * The active timetable's `• NEXT` badge updates in-place whenever a bus departs, preserving scroll position.

3. **Click-to-Play YouTube Facades & Error 153 Prevention:**
   * Video cards and modals render lightweight `i.ytimg.com/vi/{id}/hqdefault.jpg` thumbnails until tapped (**0 iframes loaded on page init**).
   * Tapping swaps in `https://www.youtube-nocookie.com/embed/{id}?autoplay=1&rel=0` with `referrerpolicy="strict-origin-when-cross-origin"` (required by YouTube to avoid Error 153 playback blocks).
   * Always includes a direct `Watch on YouTube ↗` link and detects `file://` protocol to display a friendly HTTPS hosting hint when opened locally from disk.

4. **Pin-to-Popup Continuity & Layer Auto-Recovery:**
   * Every spot and stop marker is indexed by ID (`spotMarkersById`, `stopMarkersByKey`). Clicking **Pin on Map** or tapping a route stop flies to the coordinate, automatically re-enables the layer if hidden, and opens the Leaflet popup on `moveend`.

5. **Live GPS Tracking & Safe Gamification:**
   * `navigator.geolocation.watchPosition` plots a pulsing blue dot and accuracy circle (visually capped at 250 m), auto-pauses following on `dragstart`, and powers the Haversine "Nearest Shuttle Stop & Nearest Spot" HUD.
   * **Two-Tap Passport Reset:** First tap changes the reset button into a 4-second confirmation prompt (`Tap again within 4s to confirm reset`), preventing accidental loss of progress.

6. **Constant-Speed Bus Simulator & Artistic Basemap Styling:**
   * Unevenly spaced road vertices are resampled to uniform `0.00025°` steps before `requestAnimationFrame` animation.
   * A lightweight CSS filter (`saturate(0.88) contrast(0.98) brightness(1.03) sepia(0.08)`) transforms free Esri Topo tiles into a warm editorial travel map without paid vector tile keys.

---

## 6. Build-Time Pre-Baking & Verification Checklist

Before shipping any replicated property app, run these automated checks (easily executed via a short Python/Node script):

1. **Pre-Bake OSRM Road Polylines:**
   * Call `https://router.project-osrm.org/route/v1/driving/{lng1,lat1;lng2,lat2;...}?overview=full&geometries=polyline` for each route.
   * **CRITICAL:** Encoded polylines frequently contain backslash characters (`\`). Always serialize `encodedPath` with `json.dumps()` / `JSON.stringify()` before inserting into JavaScript—never paste raw strings into single-quoted JS literals without escaping.
2. **Verify YouTube Embeddability:**
   * Check `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={id}&format=json` returns HTTP 200.
   * Check `https://www.youtube.com/embed/{id}` (with an HTTP `Referer` header) does not contain `UNPLAYABLE` or `embed_disabled`.
3. **Verify Cover Photo URLs:**
   * Send `HEAD` requests to all `spots[].image` URLs and confirm HTTP 200.
4. **Coordinate Calibration (Ground-Truthing):**
   * Never use generic neighborhood centroids—snap shuttle stops to street-side curb nodes.
   * Toggle **🛰️ Satellite** in the running app and inspect multi-bay property hubs; offset overlapping departure/return bays by a few meters so numbered markers never stack on top of each other.
5. **Browser Smoke Check:**
   * Confirm zero JS console errors (including inline SVG favicon so `/favicon.ico` never 404s).
   * Confirm `0` YouTube iframes on load, stable countdown DOM nodes, weekday/weekend schedule accuracy, and pin-to-popup behavior.

---

## 7. Multi-Agent Replication Playbook (Clone for Any Condo/Apartment in <30 Minutes)

Split replication cleanly across two stages (or two specialized agents):

### Agent A — Property & Neighborhood Research Agent (Produces `APP_CONFIG`)
1. **Ingest Property Transit:** Read condo/apartment shuttle timetable photos or PDFs → extract `routes[]` with `id`, `color`, `effectiveDate`, `notes`, ordered curb-calibrated `stops[]`, and `departures[]` tagged with `days: 'weekday' | 'weekend' | 'daily'`.
2. **Curate Surrounding Lifestyle:** Turn saved Google Maps lists, concierge guides, Xiaohongshu/Instagram bookmarks, or resident tips into `spots[]` (dining, cafés, groceries, parks, beaches, gyms, malls) with exact WGS-84 coordinates, verified hours, 1-sentence shuttle/walking tips, cover photos, and verified embeddable YouTube `videoId`s.
3. **Map Context:** Define `property`, `locale` (IANA `timeZone` + unambiguous `timeZoneLabel`), `map.quickZones`, `map.landmarks` (districts, bridges, sights, metro/LRT lines), and `zones[]`.

### Agent B — Build, Pre-Bake & QA Agent (Produces Final Single `.html`)
1. **Pre-Bake Polylines:** Fetch full-resolution OSRM polylines for every route in `APP_CONFIG.routes` and inject them safely via `JSON.stringify()`.
2. **Validate Media:** Run the YouTube oEmbed/embed check and image HTTP 200 check; swap out any unavailable/disabled videos.
3. **Assemble Single File:** Drop the validated `APP_CONFIG` block between `// BEGIN APP_CONFIG` and `// END APP_CONFIG` inside the immutable reference engine (`Macau_Shuttle_&_Food_Adventure_Map.html`), keeping all engine code intact.
4. **Calibrate & QA:** Open on a local HTTP server, verify on **🛰️ Satellite** view that pickup bays and spots sit on the right curbs, and run the smoke checklist.
5. **Deploy over HTTPS:** Rename to `index.html` and drop onto **Netlify Drop**, **Cloudflare Pages**, **Vercel**, or **GitHub Pages** so mobile GPS (`navigator.geolocation`) and YouTube embeds work seamlessly—then tap **Add to Home Screen**.

---

## 8. Companion MCP Server v2.0 (Research, Authoring & Independent Plan Publishing)

Because all property data lives inside the single `// BEGIN APP_CONFIG` … `// END APP_CONFIG` block, any app generated from this blueprint automatically works with the reusable **Property Transit & Lifestyle MCP Server** (`mcp/server.mjs`) with **zero code changes**:

* **Single Source of Truth (Read + Safe Atomic Write):** `mcp/lib/config-loader.mjs` extracts `APP_CONFIG` straight from `index.html` (or a standalone `.json` config via `--config` / `PROPERTY_CONFIG_PATH`) with hot-reload. `mcp/lib/config-writer.mjs` serializes edits safely with `JSON.stringify`, escapes `</script`, verifies every inline `<script>` block with Node's `vm.Script`, and writes atomically (`tmp` + `renameSync`) so the web app updates immediately without corruption risk.
* **17 Structured MCP Tools:**
  * **Discovery & Transit (10 read-safe tools):** `get_property_overview`, `get_map_schema_guide`, `get_next_departures`, `get_route_details`, `search_spots`, `get_spot_details`, `find_nearby`, `plan_itinerary`, `research_place` (live Nominatim geocoding, duplicate check, nearest shuttle stop + walk time, cover image & YouTube embeddability verification), and `list_plans`.
  * **Map Authoring & Plan Publishing (7 write tools, disabled under `--readonly`):** `upsert_spot`, `remove_spot`, `upsert_video`, `update_route` (auto re-bakes full-resolution OSRM road polylines when stops change), `save_plan` (publishes custom multi-step plans—mixing curated `spotId`s and auto-geocoded scenic walks/activities—directly into `APP_CONFIG.plans` for the web app's **Plans** tab and numbered Leaflet map route overlay), `delete_plan`, and `export_map_snapshot`.
* **6 Resources & 4 Prompts:** Resources `property://overview`, `property://routes`, `property://spots`, `property://plans`, `property://schema`, `property://blueprint`; prompts `plan_day_trip`, `create_custom_day_plan`, `research_and_add_place`, `late_night_supper`.
* **Smart Real-World Guardrails:** Evaluates schedules in the property's IANA timezone, enforces weekday/weekend express rules, verifies opening hours (closed days, split shifts, overnight wrap), checks YouTube iframe embeddability, and supports `--readonly` mode for public HTTP deployments.
* **Dual Transport:** Runs over **stdio** by default (Antigravity, Claude Desktop, Cursor, Windsurf) or **Streamable HTTP** (`node mcp/server.mjs --http --port 3100`) for cloud/remote agents.

---

## 9. Cloudflare Edge Deployment Architecture (`cloudflare/`)

For remote AI agents and live real-time collaboration across mobile/desktop browsers, the same shared MCP tool engine (`mcp/lib/tools.mjs`, `schedule.mjs`, `planner.mjs`, `research.mjs`) runs natively on **Cloudflare Workers** via a `ConfigStore` storage adapter (`cloudflare/src/do-store.ts`):

* **Unified Worker + Static Assets (`cloudflare/src/index.ts`):** Serves the single-file UI shell hydrated at the edge via `HTMLRewriter`, exposes Streamable HTTP MCP (`WebStandardStreamableHTTPServerTransport`) at `/mcp` and `/p/:slug/mcp`, streams R2 snapshots at `/media/*`, and provides on-the-fly offline exports at `/snapshot.html`.
* **Per-Property Durable Object (`PropertyHubDO` — SQLite + WebSocket Hibernation):** Stores normalized `meta`, `routes`, `spots`, `videos`, `plans`, and `revisions` tables with strong read-after-write consistency, backs up pre-edit configs to R2 (`list_revisions` + `restore_revision`), updates KV edge cache, and pushes live `config_updated` frames over Hibernating WebSockets so open browser tabs update immediately without refreshing.
* **Multi-Property Tenancy & Scoped Security:** D1 (`migrations/0001_registry.sql`) maps property slugs (`/p/:slug`) and SHA-256 hashed tokens (`read` = 10 tools, `plan` = 12 tools, `admin` = 19 tools including revision rollback).
* **KV Research Cache & Weekly Cron:** `RESEARCH_CACHE` caches OSM Nominatim geocodes, OSRM polylines, and YouTube checks; a weekly Cron trigger (`0 3 * * 1`) audits media health into R2.


