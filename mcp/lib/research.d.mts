export interface ResearchCacheAdapter {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, ttlSec?: number): Promise<void>;
}

export function isPublicHttpUrl(rawUrl: string): boolean;
export function slugifyId(input: string, fallback?: string): string;
export function geocodePlace(
  query: string,
  region?: string,
  limit?: number,
  cache?: ResearchCacheAdapter | null
): Promise<{ query: string; candidates: Array<Record<string, unknown>> }>;
export function verifyImageUrl(
  url: string,
  cache?: ResearchCacheAdapter | null
): Promise<{ url: string | null; ok: boolean; status: number | null; contentType?: string; error?: string }>;
export function verifyYoutubeVideo(
  videoId: string,
  cache?: ResearchCacheAdapter | null
): Promise<{
  videoId: string | null;
  exists: boolean;
  embeddable: boolean;
  title?: string | null;
  channel?: string | null;
  reason?: string | null;
  youtubeUrl?: string;
  thumbnailUrl?: string;
}>;
export function fetchOsrmEncodedPolyline(
  stops: Array<{ coords: [number, number] }>,
  cache?: ResearchCacheAdapter | null
): Promise<{ ok: boolean; encodedPath?: string; distanceMeters?: number; durationSeconds?: number; error?: string }>;
export function researchPlace(
  config: unknown,
  options?: Record<string, unknown>,
  cache?: ResearchCacheAdapter | null
): Promise<Record<string, unknown>>;
