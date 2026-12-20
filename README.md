# Macau Shuttle & Food Adventure — One Oasis Explorer + MCP Server v2.0

A zero-backend, single-file, mobile-first interactive transit + food explorer web app **paired with a read/research/write/plan MCP (Model Context Protocol) server** so AI agents can:
1. **Research new places before visiting** (geocode via OpenStreetMap Nominatim, detect duplicates, compute nearest shuttle stops & walking minutes, verify cover images & YouTube embeddability).
2. **Understand & safely edit the map** (read the schema guide, add/update/remove spots, add verified YouTube videos, update shuttle routes with automatic OSRM road-polyline re-baking, and export standalone `.html` snapshots).
3. **Independently build & publish custom day plans** (e.g., *"a nice lunch, a scenic walk in a good location, and a nice dinner with coffee"*) — automatically synced to shuttle departures and opening hours, and **immediately rendered in the web app's Plans tab & numbered Leaflet map route overlay**.

- **Live Web App (GitHub Pages):** https://1tommycheung.github.io/macau-shuttle-food-map/
- **Replicable Property Blueprint:** [`replicable-design-build-blueprint.md`](./replicable-design-build-blueprint.md)
- **MCP Server Source:** [`mcp/`](./mcp/)

---

## Web App Features

- **Saved Day Plans Tab & Numbered Map Overlay:** Displays AI-created and custom multi-step plans (supporting both curated spots and ad-hoc scenic walks/activities) with outbound/return shuttle cards, numbered `1`–`N` markers, dashed route polylines, and one-tap **Pin on Map** / **Details & Video** links.
- **Pre-Baked Real-Road Shuttle Routes (`T1`, `C1`, `M1/M2`):** Full-precision OSRM road polylines embedded directly into `APP_CONFIG` for instant rendering with zero runtime routing API calls.
- **Timezone-Locked & Weekday-Aware Countdown:** Locked to `Asia/Macau`, skips Mon–Fri express trips on weekends, and updates DOM text nodes cleanly every second without flickering.
- **21 Curated Macau Food & Buffet Spots (with Cantonese Dishes):** Includes Taipa & Peninsula local gems (*Mou Sam 武三廣潮福粉麵食館*, *Wai Kei 威記牛什小食*, *PANPAN*, *Being Canteen*, *Tip Kei*, *3345 Coffee & Vinyl*) plus headline Cotai luxury buffets (*Hampton Court 漢普閣*, *Le Buffet 巴黎人*, *Spotlight 星滙餐廳*, *The Grand Buffet 自助山*).
- **Click-to-Play YouTube Facades:** Zero eager iframes on load, verified embeddable videos via `youtube-nocookie.com` with `strict-origin-when-cross-origin`.
- **Live GPS HUD & Gamified Foodie Passport:** Real-time Haversine nearest shuttle stop & nearest spot finder (over HTTPS) plus `localStorage`-saved stamps with safe two-tap reset.

---

## Companion MCP Server (`mcp/` — v2.0)

The MCP server reads **and safely writes** `APP_CONFIG` directly between `// BEGIN APP_CONFIG` and `// END APP_CONFIG` inside `index.html` (or any standalone `.json` config via `--config` / `PROPERTY_CONFIG_PATH`). Every write is validated with Node's `vm.Script` syntax check before atomically replacing the file on disk, so **the web app and MCP server stay 100% in sync with zero drift**.

### Exposed MCP Capabilities (17 Tools · 6 Resources · 4 Prompts)

#### 1. Discovery, Transit & Planning (Read-Only Safe)
1. `get_property_overview` — Property hub metadata, current destination local time, routes (with decoded OSRM distances), zones, categories, and spot/video/plan counts.
2. `get_map_schema_guide` — Explains how the single-file map works, its `APP_CONFIG` schema (`spots`, `routes`, `videos`, `plans`), valid zones/routes/categories, and recommended agent workflows.
3. `get_next_departures` — Timezone-locked, weekday/weekend-aware upcoming shuttle departures (live or planned for any future `dayOfWeek` + `HH:MM`).
4. `get_route_details` — Full ordered stops, conditional stop notes, and timetable filtered by `all | today | weekday | weekend`.
5. `search_spots` — Search/filter by English or Cantonese keyword (e.g. `牛什`, `蠔仔`, `lobster`), zone, route, category, minimum rating, and `openAtTime` / `openOnDay` (handles closed days, split shifts, and overnight hours like `16:40–04:30`).
6. `get_spot_details` — Full guide with Cantonese dishes, live open/closed check, nearest shuttle stop + walking minutes, upcoming departures, Google Maps URL, and YouTube link.
7. `find_nearby` — Haversine proximity search around GPS `[lat, lng]`, a `spotId`, or a shuttle `stopCode` (e.g. `C4`, `T6`, `M4`).
8. `plan_itinerary` — Auto-generates a shuttle-synced, opening-hours-verified itinerary from curated spots.
9. `research_place` — **Pre-visit research**: geocodes via OSM Nominatim, checks duplicates against existing map spots, finds nearest shuttle stop & walking minutes, verifies optional cover image HTTP 200 and YouTube oEmbed/embeddability, and returns a ready-to-save draft payload.
10. `list_plans` — Lists all saved custom plans currently rendered in the web app's **Plans** tab.

#### 2. Map Authoring & Custom Plan Publishing (Disabled with `--readonly`)
11. `upsert_spot` — Add a new spot or update an existing spot in `APP_CONFIG.spots` (auto-geocodes if `coords` omitted, auto-generates `shuttleTip`, optionally verifies image & YouTube embeddability).
12. `remove_spot` — Remove a spot by ID (and optionally linked videos).
13. `upsert_video` — Add/update a verified YouTube video in `APP_CONFIG.videos` (rejects unembeddable/broken videos by default and auto-fills title & channel via oEmbed).
14. `update_route` — Update route notes, effective date, departures, or stops; automatically re-bakes full-resolution OSRM road-snapped polylines when stops change.
15. `save_plan` — Independently create and save a custom multi-step plan (combining curated `spotId`s and custom walk/sight locations with auto-geocoding, opening-hours warnings, walking/taxi notes, and synced outbound/return shuttles) directly into `APP_CONFIG.plans` so the web app updates immediately.
16. `delete_plan` — Delete a saved plan by ID.
17. `export_map_snapshot` — Export a standalone `.html` (or `.json`) snapshot of the full map under `snapshots/`.

#### Resources & Prompts
* **6 Resources:** `property://overview`, `property://routes`, `property://spots`, `property://plans`, `property://schema`, `property://blueprint`
* **4 Prompts:** `plan_day_trip`, `create_custom_day_plan`, `research_and_add_place`, `late_night_supper`

### Quick Start (Local Stdio — Antigravity / Claude Desktop / Cursor)

```bash
cd mcp
npm install
npm test   # Runs automated read, live research, write, plan-saving & --readonly tests
```

Add to your `mcp_config.json` (Antigravity, Claude Desktop, Cursor, Windsurf):

```json
{
  "mcpServers": {
    "macau-shuttle-explorer": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/macau-shuttle-food-map/mcp/server.mjs"]
    }
  }
}
```

> **Tip:** Pass `--readonly` to expose only the 10 read/research tools (useful for public HTTP deployments), or pass `--config /PATH/TO/other-condo/index.html` to serve any replicated property app!

### Remote Streamable HTTP Mode

```bash
cd mcp
npm run start:http
# Listening at http://127.0.0.1:3100/mcp (health check at GET /health)
# For read-only remote hosting: node server.mjs --http --port 3100 --readonly
```

---

## Cloudflare Edge Deployment (`cloudflare/`)

Deploy the entire web app + real-time WebSocket live sync + remote Streamable HTTP MCP v2.0 server as a **single Cloudflare Worker** (runs on Cloudflare's **$0/mo Free Tier** for single-property use, or scales to multi-property `/p/:slug` hosting):

- **Unified Worker + Static Assets:** Serves `index.html` hydrated at the edge via `HTMLRewriter`, `/api/config`, `/snapshot.html` (on-the-fly offline `.html` download), `/ws`, `/media/*` (R2), and `/mcp`.
- **Per-Property Durable Object (`PropertyHubDO` — SQLite + WebSocket Hibernation):** Authoritative storage for spots/routes/videos/plans with automatic R2 pre-edit backups (`list_revisions` / `restore_revision`) and **<100ms live push** to open browser tabs (no page refresh needed when an AI agent calls `save_plan`!).
- **Scoped Bearer Auth (`read` / `plan` / `admin`):** Set via Worker Secrets (`MCP_ADMIN_TOKEN`, `MCP_PLAN_TOKEN`, `MCP_READ_TOKEN`) or D1 hashed tokens (`REGISTRY_DB`).
- **KV Research Cache & Weekly Cron:** Caches Nominatim geocodes, OSRM polylines, and YouTube checks in `RESEARCH_CACHE`; weekly Cron audits cover image & YouTube health into `SNAPSHOTS_R2`.

### Local Dev & Production Deploy

```bash
cd cloudflare
npm install
npm test          # End-to-end Wrangler test (DO SQLite, WS live sync, scoped MCP, R2, multi-property)
npm run dev       # Local preview at http://127.0.0.1:8787 (MCP at /mcp)
```

To deploy to your own Cloudflare account:
```bash
cd cloudflare
npx wrangler d1 create property-explorer-registry
npx wrangler kv namespace create RESEARCH_CACHE
npx wrangler r2 bucket create property-explorer-snapshots
# Paste the generated D1 database_id and KV id into cloudflare/wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put MCP_ADMIN_TOKEN
npx wrangler secret put MCP_PLAN_TOKEN
npm run deploy
```

---

## Replicating for Another Condo or City

See [`replicable-design-build-blueprint.md`](./replicable-design-build-blueprint.md) for the canonical `APP_CONFIG` data contract, build-time polyline pre-baking workflow, MCP v2.0 integration, Cloudflare edge architecture, and multi-agent replication playbook.
