import { findNearestStop, haversineMeters } from './planner.mjs';

const USER_AGENT =
  'PropertyTransitLifestyleMCP/2.0 (+https://github.com/1TommyCheung/macau-shuttle-food-map)';
const DEFAULT_REFERER = 'https://1tommycheung.github.io/';

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function withCache(cache, key, ttlSec, loaderFn) {
  if (cache && typeof cache.get === 'function') {
    try {
      const hit = await cache.get(key);
      if (hit !== null && hit !== undefined) {
        return hit;
      }
    } catch {
      // Ignore cache read failures and proceed live
    }
  }
  const fresh = await loaderFn();
  if (cache && typeof cache.set === 'function' && fresh !== null && fresh !== undefined) {
    try {
      await cache.set(key, fresh, ttlSec);
    } catch {
      // Ignore cache write failures
    }
  }
  return fresh;
}

/**
 * Basic SSRF guard for user/agent-supplied image URLs.
 * Only permits public http/https URLs (blocks localhost, metadata IPs, RFC1918).
 */
export function isPublicHttpUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^0\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function slugifyId(input, fallback = 'spot') {
  const slug = String(input || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || `${fallback}-${Date.now().toString(36)}`;
}

/**
 * Geocodes a place or address via OpenStreetMap Nominatim (with optional KV cache).
 */
export async function geocodePlace(query, region = '', limit = 4, cache = null) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery) {
    throw new Error('Geocoding query cannot be empty.');
  }

  const cacheKey = `geo:${cleanQuery.toLowerCase()}|${String(region || '').toLowerCase()}|${limit}`;
  return withCache(cache, cacheKey, 60 * 60 * 24 * 7, async () => {
    const attempts = [];
    if (region && !cleanQuery.toLowerCase().includes(region.toLowerCase())) {
      attempts.push(`${cleanQuery}, ${region}`);
    }
    attempts.push(cleanQuery);

    for (const q of attempts) {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=${limit}&addressdetails=1&q=${encodeURIComponent(q)}`;
      try {
        const resp = await fetchWithTimeout(
          url,
          {
            headers: {
              'User-Agent': USER_AGENT,
              'Accept-Language': 'en,zh-Hant;q=0.8',
            },
          },
          9000
        );
        if (!resp.ok) continue;
        const data = await resp.json();
        if (Array.isArray(data) && data.length > 0) {
          return {
            query: q,
            candidates: data.map((item) => {
              const lat = Number(Number(item.lat).toFixed(5));
              const lng = Number(Number(item.lon).toFixed(5));
              return {
                name: item.name || cleanQuery,
                displayName: item.display_name,
                lat,
                lng,
                coords: [lat, lng],
                type: item.type || item.class || 'place',
                category: item.category || item.class || null,
              };
            }),
          };
        }
      } catch {
        // fall through to next attempt
      }
    }

    return { query: attempts[0], candidates: [] };
  });
}

/**
 * Verifies that a cover image URL returns HTTP 200 (with SSRF guard).
 */
export async function verifyImageUrl(url, cache = null) {
  if (!url) return { url: null, ok: false, status: null, error: 'No URL provided' };
  if (!isPublicHttpUrl(url)) {
    return {
      url,
      ok: false,
      status: null,
      error: 'Blocked non-public or invalid URL scheme (must be public http/https).',
    };
  }

  return withCache(cache, `img:${url}`, 60 * 60 * 24, async () => {
    try {
      let resp = await fetchWithTimeout(
        url,
        { method: 'HEAD', headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' },
        7000
      );
      if (resp.status === 405 || resp.status === 403) {
        resp = await fetchWithTimeout(
          url,
          {
            method: 'GET',
            headers: { 'User-Agent': USER_AGENT, Range: 'bytes=0-0' },
            redirect: 'follow',
          },
          7000
        );
      }
      const contentType = resp.headers.get('content-type') || '';
      return {
        url,
        ok: resp.ok && (contentType === '' || contentType.startsWith('image/')),
        status: resp.status,
        contentType,
      };
    } catch (err) {
      return { url, ok: false, status: null, error: err.message };
    }
  });
}

/**
 * Verifies a YouTube video exists via oEmbed and allows third-party iframe embedding.
 */
export async function verifyYoutubeVideo(videoId, cache = null) {
  if (!videoId) {
    return { videoId: null, exists: false, embeddable: false, error: 'No videoId provided' };
  }
  const cleanId = String(videoId).trim();

  return withCache(cache, `yt:${cleanId}`, 60 * 60 * 24 * 3, async () => {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${cleanId}`
    )}&format=json`;
    const embedUrl = `https://www.youtube.com/embed/${encodeURIComponent(cleanId)}`;

    let exists = false;
    let title = null;
    let channel = null;

    try {
      const oResp = await fetchWithTimeout(
        oembedUrl,
        { headers: { 'User-Agent': USER_AGENT } },
        7000
      );
      if (oResp.ok) {
        const data = await oResp.json();
        exists = true;
        title = data.title || null;
        channel = data.author_name || null;
      }
    } catch {
      // ignore and still try embed check
    }

    let embeddable = false;
    let embedReason = null;
    try {
      const eResp = await fetchWithTimeout(
        embedUrl,
        {
          headers: {
            'User-Agent': USER_AGENT,
            Referer: DEFAULT_REFERER,
          },
        },
        8000
      );
      if (eResp.ok) {
        const html = await eResp.text();
        const blocked =
          html.includes('"status":"UNPLAYABLE"') ||
          html.includes('\\"status\\":\\"UNPLAYABLE\\"') ||
          html.includes('"status":"ERROR"') ||
          html.includes('\\"status\\":\\"ERROR\\"') ||
          html.includes('\\"status\\":\\"LOGIN_REQUIRED\\"') ||
          html.includes('Video unavailable') ||
          html.includes('Playback on other websites has been disabled');
        embeddable = !blocked;
        if (blocked) embedReason = 'Video owner disabled embedding or video is unavailable.';
      } else {
        embedReason = `Embed endpoint returned HTTP ${eResp.status}`;
      }
    } catch (err) {
      embedReason = err.message;
    }

    return {
      videoId: cleanId,
      exists,
      embeddable,
      title,
      channel,
      reason: embedReason,
      youtubeUrl: `https://www.youtube.com/watch?v=${cleanId}`,
      thumbnailUrl: `https://i.ytimg.com/vi/${cleanId}/hqdefault.jpg`,
    };
  });
}

/**
 * Fetches full-resolution road-snapped Google Encoded Polyline from OSRM for a route's stops.
 */
export async function fetchOsrmEncodedPolyline(stops, cache = null) {
  if (!Array.isArray(stops) || stops.length < 2) {
    return { ok: false, error: 'At least 2 stops are required to compute a road polyline.' };
  }
  const coordStr = stops.map((s) => `${s.coords[1]},${s.coords[0]}`).join(';');
  const cacheKey = `osrm:${coordStr}`;

  return withCache(cache, cacheKey, 60 * 60 * 24 * 30, async () => {
    const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=polyline`;
    try {
      const resp = await fetchWithTimeout(url, { headers: { 'User-Agent': USER_AGENT } }, 10000);
      if (!resp.ok) {
        return { ok: false, error: `OSRM HTTP ${resp.status}` };
      }
      const data = await resp.json();
      const route = data?.routes?.[0];
      if (!route?.geometry) {
        return { ok: false, error: 'OSRM returned no route geometry.' };
      }
      return {
        ok: true,
        encodedPath: route.geometry,
        distanceMeters: Math.round(route.distance || 0),
        durationSeconds: Math.round(route.duration || 0),
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
}

/**
 * Checks whether a candidate place already exists in APP_CONFIG.spots by name or proximity.
 */
export function findPotentialDuplicates(config, { name, coords, proximityMeters = 80 }) {
  const normName = String(name || '').trim().toLowerCase();
  const matches = [];

  for (const spot of config.spots) {
    const reasons = [];
    let distanceMeters = null;

    if (Array.isArray(coords) && coords.length === 2 && Array.isArray(spot.coords)) {
      distanceMeters = Math.round(
        haversineMeters(coords[0], coords[1], spot.coords[0], spot.coords[1])
      );
      if (distanceMeters <= proximityMeters) {
        reasons.push(`within ${distanceMeters}m`);
      }
    }

    if (normName && normName.length >= 3) {
      const hay = `${spot.name || ''} ${spot.cn || ''}`.toLowerCase();
      if (hay.includes(normName) || (spot.name && normName.includes(spot.name.toLowerCase()))) {
        reasons.push('similar name');
      }
    }

    if (reasons.length > 0) {
      matches.push({
        id: spot.id,
        name: spot.name,
        cantoneseName: spot.cn || '',
        distanceMeters,
        reasons,
      });
    }
  }

  return matches;
}

/**
 * End-to-end pre-visit place research helper (Node & Cloudflare Workers compatible).
 */
export async function researchPlace(
  config,
  { query, region, coords, videoId, imageUrl, category = 'dining', suggestedName } = {},
  cache = null
) {
  const searchRegion = region || config.locale?.mapsRegion || '';
  let geocodeResult = { query: query || '', candidates: [] };
  let resolvedCoords = Array.isArray(coords) && coords.length === 2 ? coords : null;

  if (!resolvedCoords && query) {
    geocodeResult = await geocodePlace(query, searchRegion, 4, cache);
    if (geocodeResult.candidates.length > 0) {
      resolvedCoords = geocodeResult.candidates[0].coords;
    }
  }

  const placeName = suggestedName || geocodeResult.candidates[0]?.name || query || 'New Spot';
  const duplicates = findPotentialDuplicates(config, {
    name: placeName,
    coords: resolvedCoords,
  });

  const nearestStop = resolvedCoords ? findNearestStop(config, resolvedCoords, null) : null;
  const inferredRouteId = nearestStop?.routeId || config.routes[0]?.id || '';
  const inferredZoneObj =
    config.zones.find((z) => z.id === inferredRouteId) ||
    config.zones.find((z) => z.id !== 'ALL') ||
    config.zones[0];

  const [imageCheck, videoCheck] = await Promise.all([
    imageUrl ? verifyImageUrl(imageUrl, cache) : Promise.resolve(null),
    videoId ? verifyYoutubeVideo(videoId, cache) : Promise.resolve(null),
  ]);

  const draftShuttleTip = nearestStop
    ? `Take ${nearestStop.routeName} to ${nearestStop.stopCode} (${nearestStop.stopName}), then ~${nearestStop.estimatedWalkMins}-min walk (${nearestStop.distanceMeters}m).`
    : `Check taxi or nearest shuttle from ${config.property.hubName}.`;

  return {
    query: query || placeName,
    region: searchRegion,
    geocoded: Boolean(resolvedCoords),
    topLocation: geocodeResult.candidates[0] || (resolvedCoords ? { coords: resolvedCoords } : null),
    alternateCandidates: geocodeResult.candidates.slice(1),
    possibleDuplicates: duplicates,
    nearestShuttleStop: nearestStop,
    imageCheck,
    videoCheck,
    readyToSaveDraft: resolvedCoords
      ? {
          id: slugifyId(placeName),
          name: placeName,
          cn: '',
          emoji: '📍',
          zone: inferredZoneObj?.id || inferredRouteId || 'ALL',
          zoneLabel: inferredZoneObj?.label || inferredRouteId || 'Local',
          busRoute: inferredRouteId,
          category,
          rating: 4.5,
          isNew: true,
          coords: resolvedCoords,
          address: geocodeResult.candidates[0]?.displayName || query || '',
          hours: 'Daily 11:00 – 22:00 (Verify before visit)',
          shuttleTip: draftShuttleTip,
          description: '',
          dishes: [],
          image: imageCheck?.ok ? imageUrl : '',
          videoId: videoCheck?.embeddable ? videoCheck.videoId : null,
        }
      : null,
  };
}
