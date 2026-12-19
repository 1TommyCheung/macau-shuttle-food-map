# Macau Shuttle & Food Adventure — One Oasis Explorer + MCP Server

A zero-backend, single-file, mobile-first interactive transit + food explorer web app **paired with a config-driven MCP (Model Context Protocol) server** so AI agents can query live shuttle schedules, check Cantonese dish highlights, verify opening hours, and build shuttle-synced itineraries.

- **Live Web App (GitHub Pages):** https://1tommycheung.github.io/macau-shuttle-food-map/
- **Replicable Property Blueprint:** [`replicable-design-build-blueprint.md`](./replicable-design-build-blueprint.md)
- **MCP Server Source:** [`mcp/`](./mcp/)

---

## Web App Features

- **Pre-Baked Real-Road Shuttle Routes (`T1`, `C1`, `M1/M2`):** Full-precision OSRM road polylines embedded directly into `APP_CONFIG` for instant rendering with zero runtime routing API calls.
- **Timezone-Locked & Weekday-Aware Countdown:** Locked to `Asia/Macau`, skips Mon–Fri express trips on weekends, and updates DOM text nodes cleanly every second without flickering.
- **21 Curated Macau Food & Buffet Spots (with Cantonese Dishes):** Includes Taipa & Peninsula local gems (*Mou Sam 武三廣潮福粉麵食館*, *Wai Kei 威記牛什小食*, *PANPAN*, *Being Canteen*, *Tip Kei*, *3345 Coffee & Vinyl*) plus headline Cotai luxury buffets (*Hampton Court 漢普閣*, *Le Buffet 巴黎人*, *Spotlight 星滙餐廳*, *The Grand Buffet 自助山*).
- **Click-to-Play YouTube Facades:** Zero eager iframes on load, verified embeddable videos via `youtube-nocookie.com` with `strict-origin-when-cross-origin`.
- **Live GPS HUD & Gamified Foodie Passport:** Real-time Haversine nearest shuttle stop & nearest spot finder (over HTTPS) plus `localStorage`-saved stamps with safe two-tap reset.

---

## Companion MCP Server (`mcp/`)

The MCP server reads **`APP_CONFIG` directly from `index.html`** (with automatic hot-reload on file edits)—or from any other property's `.html` / `.json` config via `--config` or `PROPERTY_CONFIG_PATH`. Updating a shuttle time or adding a restaurant in `index.html` immediately updates the MCP server with **zero data drift**.

### Exposed MCP Capabilities

* **7 Tools:**
  1. `get_property_overview` — Property hub info, current destination local time, routes (with decoded OSRM distances), zones, and categories.
  2. `get_next_departures` — Timezone-locked, weekday/weekend-aware upcoming shuttle departures (live or planned for any future `dayOfWeek` + `HH:MM`).
  3. `get_route_details` — Full ordered stops, conditional stop notes, and timetable filtered by `all | today | weekday | weekend`.
  4. `search_spots` — Search/filter by English or Cantonese keyword (e.g. `牛什`, `蠔仔`, `lobster`), zone, route, category, minimum rating, and `openAtTime` / `openOnDay` (handles closed days, split lunch/dinner shifts, and overnight supper hours like `16:40–04:30`).
  5. `get_spot_details` — Full guide with Cantonese dishes, live open/closed check, nearest shuttle stop + walking minutes, upcoming departures, Google Maps URL, and YouTube preview link.
  6. `find_nearby` — Haversine proximity search around GPS `[lat, lng]`, a `spotId`, or a shuttle `stopCode` (e.g. `C4`, `T6`, `M4`).
  7. `plan_itinerary` — Builds a shuttle-synced, opening-hours-verified, geographically sequenced trip from the property hub (automatically factoring shuttle wait times, closed-day warnings, and last-bus return cutoffs).
* **4 Resources:** `property://overview`, `property://routes`, `property://spots`, `property://blueprint`
* **2 Prompts:** `plan_day_trip`, `late_night_supper`

### Quick Start (Local Stdio — Antigravity / Claude Desktop / Cursor)

```bash
cd mcp
npm install
npm test   # Runs automated end-to-end MCP client verification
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

To point the same MCP server at **another replicated condo or city app**, pass `--config`:

```json
{
  "mcpServers": {
    "my-condo-explorer": {
      "command": "node",
      "args": [
        "/ABSOLUTE/PATH/TO/macau-shuttle-food-map/mcp/server.mjs",
        "--config",
        "/ABSOLUTE/PATH/TO/other-condo/index.html"
      ]
    }
  }
}
```

### Remote Streamable HTTP Mode

```bash
cd mcp
npm run start:http
# Listening at http://127.0.0.1:3100/mcp (health check at GET /health)
```

---

## Replicating for Another Condo or City

See [`replicable-design-build-blueprint.md`](./replicable-design-build-blueprint.md) for the canonical `APP_CONFIG` data contract, build-time polyline pre-baking workflow, MCP server integration, and multi-agent replication playbook.
