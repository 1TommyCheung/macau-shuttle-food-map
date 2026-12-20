export type McpScope = 'read' | 'plan' | 'admin';

export interface AppConfig {
  property: {
    title: string;
    hubName: string;
    hubLocalName?: string;
    subtitle?: string;
    [key: string]: unknown;
  };
  locale: {
    timeZone: string;
    mapsRegion?: string;
    [key: string]: unknown;
  };
  ui?: Record<string, unknown>;
  map?: Record<string, unknown>;
  zones: Array<{ id: string; label: string }>;
  routes: Array<{
    id: string;
    name: string;
    stops: Array<{ code: string; name: string; coords: [number, number]; cn?: string; note?: string }>;
    departures: Array<unknown>;
    encodedPath?: string;
    [key: string]: unknown;
  }>;
  spots: Array<{
    id: string;
    name: string;
    zone: string;
    category?: string;
    coords: [number, number];
    image?: string;
    videoId?: string | null;
    [key: string]: unknown;
  }>;
  videos?: Array<{
    videoId: string;
    spotId?: string | null;
    [key: string]: unknown;
  }>;
  plans?: Array<{
    id: string;
    title: string;
    dayOfWeek?: string;
    [key: string]: unknown;
  }>;
}

export interface SaveMeta {
  action: string;
  eventType?: string;
  actor?: string;
  summary?: string;
}

export interface Env {
  ASSETS: Fetcher;
  PROPERTY_HUB: DurableObjectNamespace;
  REGISTRY_DB?: D1Database;
  RESEARCH_CACHE?: KVNamespace;
  SNAPSHOTS_R2?: R2Bucket;

  DEFAULT_PROPERTY_SLUG?: string;
  ALLOW_UNAUTH_READ_MCP?: string;
  MCP_READ_TOKEN?: string;
  MCP_PLAN_TOKEN?: string;
  MCP_ADMIN_TOKEN?: string;
}
