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
} from './schedule.mjs';

const WALK_METERS_PER_MIN = 75;

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function decodePolyline(str, precision = 5) {
  let index = 0;
  let lat = 0;
  let lng = 0;
  const coords = [];
  const factor = Math.pow(10, precision);
  while (index < str.length) {
    let b;
    let shift = 0;
    let result = 0;
    do {
      b = str.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      b = str.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    coords.push([lat / factor, lng / factor]);
  }
  return coords;
}

export function computeRouteDistanceKm(route) {
  const pts = route.encodedPath
    ? decodePolyline(route.encodedPath)
    : route.stops.map((s) => s.coords);
  let meters = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    meters += haversineMeters(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
  }
  return Number((meters / 1000).toFixed(2));
}

export function findNearestStop(config, coords, preferredRouteId = null) {
  let best = null;
  const candidateRoutes =
    preferredRouteId && config.routes.some((r) => r.id === preferredRouteId)
      ? config.routes.filter((r) => r.id === preferredRouteId)
      : config.routes;

  for (const route of candidateRoutes) {
    for (const stop of route.stops) {
      const dist = haversineMeters(coords[0], coords[1], stop.coords[0], stop.coords[1]);
      if (!best || dist < best.distanceMeters) {
        best = {
          routeId: route.id,
          routeName: route.name,
          stopCode: stop.code,
          stopName: stop.name,
          stopLocalName: stop.cn || '',
          stopNote: stop.note || null,
          coords: stop.coords,
          distanceMeters: Math.round(dist),
          estimatedWalkMins: Math.max(1, Math.round(dist / WALK_METERS_PER_MIN)),
        };
      }
    }
  }
  return best;
}

export function enrichSpot(config, spot) {
  const nearestOnPreferred = findNearestStop(config, spot.coords, spot.busRoute || null);
  const nearestOverall = findNearestStop(config, spot.coords, null);
  return {
    ...spot,
    nearestShuttleStop: nearestOnPreferred || nearestOverall,
    googleMapsUrl:
      Array.isArray(spot.coords) && spot.coords.length === 2
        ? `https://www.google.com/maps/search/?api=1&query=${spot.coords[0]},${spot.coords[1]}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
            `${spot.name} ${config.locale.mapsRegion || ''}`.trim()
          )}`,
    youtubeUrl: spot.videoId ? `https://www.youtube.com/watch?v=${spot.videoId}` : null,
  };
}

export function findNearby(config, { lat, lng, spotId, stopCode, radiusMeters = 1500, limit = 8 }) {
  let originCoords = null;
  let originLabel = null;

  if (spotId) {
    const spot = config.spots.find((s) => s.id === spotId);
    if (!spot) throw new Error(`Unknown spotId: ${spotId}`);
    originCoords = spot.coords;
    originLabel = `${spot.name} (${spot.cn || spot.id})`;
  } else if (stopCode) {
    for (const route of config.routes) {
      const stop = route.stops.find((st) => st.code.toLowerCase() === stopCode.toLowerCase());
      if (stop) {
        originCoords = stop.coords;
        originLabel = `Stop ${stop.code} — ${stop.name} (${route.name})`;
        break;
      }
    }
    if (!originCoords) throw new Error(`Unknown stopCode: ${stopCode}`);
  } else if (typeof lat === 'number' && typeof lng === 'number') {
    originCoords = [lat, lng];
    originLabel = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  } else {
    throw new Error('Provide either (lat, lng), spotId, or stopCode.');
  }

  const nearbyStops = [];
  for (const route of config.routes) {
    for (const stop of route.stops) {
      const d = haversineMeters(originCoords[0], originCoords[1], stop.coords[0], stop.coords[1]);
      if (d <= radiusMeters) {
        nearbyStops.push({
          routeId: route.id,
          routeName: route.name,
          code: stop.code,
          name: stop.name,
          localName: stop.cn || '',
          note: stop.note || null,
          distanceMeters: Math.round(d),
          estimatedWalkMins: Math.max(1, Math.round(d / WALK_METERS_PER_MIN)),
        });
      }
    }
  }
  nearbyStops.sort((a, b) => a.distanceMeters - b.distanceMeters);

  const nearbySpots = config.spots
    .filter((s) => s.id !== spotId)
    .map((s) => {
      const d = haversineMeters(originCoords[0], originCoords[1], s.coords[0], s.coords[1]);
      return {
        id: s.id,
        name: s.name,
        localName: s.cn || '',
        emoji: s.emoji,
        category: s.category || 'general',
        zone: s.zone,
        rating: s.rating,
        dishes: s.dishes,
        shuttleTip: s.shuttleTip,
        distanceMeters: Math.round(d),
        estimatedWalkMins: Math.max(1, Math.round(d / WALK_METERS_PER_MIN)),
      };
    })
    .filter((s) => s.distanceMeters <= radiusMeters)
    .sort((a, b) => a.distanceMeters - b.distanceMeters)
    .slice(0, limit);

  return {
    origin: { label: originLabel, coords: originCoords },
    radiusMeters,
    nearestShuttleStops: nearbyStops.slice(0, limit),
    nearestSpots: nearbySpots,
  };
}

/**
 * Generates a shuttle-synced, opening-hours-verified itinerary starting from the property hub.
 */
export function planItinerary(config, options = {}) {
  const {
    startTime,
    dayOfWeek,
    durationHours = 5,
    zones,
    categories,
    mustIncludeSpotIds = [],
    excludeSpotIds = [],
    maxSpots = 4,
    pacing = 'balanced',
  } = options;

  const timeZone = config.locale.timeZone;
  const now = getDestinationNow(timeZone);
  const targetDayIndex = parseDayOfWeek(dayOfWeek) ?? now.dayIndex;
  const targetDayLabel = DAY_LABELS[targetDayIndex];
  const requestedStartMin = parseHHMM(startTime) ?? now.minutesOfDay;
  const endLimitMin = requestedStartMin + Math.round(durationHours * 60);

  const dwellByPacing = { relaxed: 85, balanced: 60, packed: 45 };
  const baseDwell = dwellByPacing[pacing] ?? 60;

  const excludeSet = new Set(excludeSpotIds);
  const mustSet = new Set(mustIncludeSpotIds);

  // Build candidate pool
  const mustSpots = mustIncludeSpotIds
    .map((id) => config.spots.find((s) => s.id === id))
    .filter(Boolean);

  let pool = config.spots.filter((s) => !excludeSet.has(s.id) && !mustSet.has(s.id));

  if (Array.isArray(zones) && zones.length) {
    const zSet = new Set(zones.map((z) => z.toUpperCase()));
    pool = pool.filter((s) => zSet.has(String(s.zone).toUpperCase()));
  }
  if (Array.isArray(categories) && categories.length) {
    const cSet = new Set(categories.map((c) => c.toLowerCase()));
    pool = pool.filter((s) => cSet.has(String(s.category || '').toLowerCase()));
  }

  // Sort optional pool by rating desc, prioritizing isNew slightly for variety
  pool.sort((a, b) => Number(b.rating || 0) - Number(a.rating || 0));

  // Choose best outbound shuttle route considering both spot coverage AND actual wait time
  const routeCounts = {};
  for (const s of [...mustSpots, ...pool.slice(0, maxSpots * 2)]) {
    if (s.busRoute) routeCounts[s.busRoute] = (routeCounts[s.busRoute] || 0) + (mustSet.has(s.id) ? 3 : 1);
  }
  const candidateRouteIds = Object.keys(routeCounts).length
    ? Object.keys(routeCounts)
    : config.routes.map((r) => r.id);

  let primaryRoute = config.routes[0];
  let outboundInfo = null;
  let bestRouteScore = -Infinity;

  for (const rId of candidateRouteIds) {
    const r = config.routes.find((rt) => rt.id === rId);
    if (!r) continue;
    const info = getUpcomingDepartures(r, {
      timeZone,
      atTime: formatMinutesAsHHMM(requestedStartMin),
      dayOfWeek: targetDayLabel,
      count: 3,
    });
    const nextToday = info.upcoming.find((u) => u.dayOffset === 0);
    const waitMins = nextToday ? parseHHMM(nextToday.time) - requestedStartMin : 999;
    const waitBonus = waitMins <= 45 ? 10 : waitMins <= 90 ? 5 : -10;
    const score = (routeCounts[rId] || 1) + waitBonus - waitMins / 60;
    if (score > bestRouteScore) {
      bestRouteScore = score;
      primaryRoute = r;
      outboundInfo = info;
    }
  }

  const firstTodayShuttle = outboundInfo?.upcoming.find((u) => u.dayOffset === 0) || null;
  const warnings = [];

  let currentMin = requestedStartMin;
  let outboundPlan = null;

  if (firstTodayShuttle) {
    const depMin = parseHHMM(firstTodayShuttle.time);
    const rideMins = primaryRoute.id === 'M1' ? 25 : 15;
    if (depMin - requestedStartMin <= 90) {
      outboundPlan = {
        mode: 'property-shuttle',
        routeId: primaryRoute.id,
        routeName: primaryRoute.name,
        localName: primaryRoute.localName,
        departureTime: firstTodayShuttle.label,
        waitMins: depMin - requestedStartMin,
        estimatedRideMins: rideMins,
        arrivalTime: formatMinutesAsHHMM(depMin + rideMins),
        hubDepartureStop: primaryRoute.stops[0]?.name || config.property.hubName,
      };
      currentMin = depMin + rideMins;
    } else {
      warnings.push(
        `Next ${primaryRoute.name} bus isn't until ${firstTodayShuttle.label} (${depMin - requestedStartMin} mins wait); starting via taxi/walk from ${config.property.hubName}.`
      );
      outboundPlan = {
        mode: 'taxi-or-walk',
        note: `Next ${primaryRoute.name} shuttle is at ${firstTodayShuttle.label}. Take a short taxi or walk directly from ${config.property.hubName}.`,
        departureTime: formatMinutesAsHHMM(requestedStartMin),
        arrivalTime: formatMinutesAsHHMM(requestedStartMin + 12),
      };
      currentMin = requestedStartMin + 12;
    }
  } else {
    warnings.push(
      `No remaining ${primaryRoute?.name || 'shuttle'} departures on ${targetDayLabel} after ${formatMinutesAsHHMM(requestedStartMin)} (last bus: ${outboundInfo?.lastBusOfDay || 'N/A'}). Use taxi/ride-share from ${config.property.hubName}.`
    );
    outboundPlan = {
      mode: 'taxi-or-walk',
      note: `After last shuttle (${outboundInfo?.lastBusOfDay || 'N/A'}); take a taxi from ${config.property.hubName}.`,
      departureTime: formatMinutesAsHHMM(requestedStartMin),
      arrivalTime: formatMinutesAsHHMM(requestedStartMin + 12),
    };
    currentMin = requestedStartMin + 12;
  }

  // Starting anchor coordinates: destination stop or property hub
  const hubCoords = primaryRoute?.stops[0]?.coords || config.map.defaultCenter;
  let currentCoords =
    mustSpots[0]?.coords ||
    pool[0]?.coords ||
    primaryRoute?.stops[Math.min(2, (primaryRoute.stops.length || 1) - 1)]?.coords ||
    hubCoords;

  // Greedily pick & sequence spots by nearest-neighbor while checking opening hours
  const remaining = [...mustSpots, ...pool];
  const scheduled = [];
  const skippedClosed = [];

  while (scheduled.length < maxSpots && remaining.length > 0 && currentMin < endLimitMin) {
    // Prioritize mustInclude spots first, then nearest open spot
    let chosenIdx = -1;
    let bestScore = Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const spot = remaining[i];
      const dist = scheduled.length === 0 ? 0 : haversineMeters(currentCoords[0], currentCoords[1], spot.coords[0], spot.coords[1]);
      const transitMins = scheduled.length === 0 ? 0 : dist <= 1200 ? Math.max(3, Math.round(dist / WALK_METERS_PER_MIN)) : Math.max(8, Math.round(dist / 350));
      const arrivalMin = currentMin + transitMins;
      const openCheck = checkSpotOpen(spot.hours, targetDayIndex, arrivalMin);

      if (openCheck.isOpen === false) {
        continue;
      }

      const isMust = mustSet.has(spot.id);
      const score = (isMust ? -100000 : 0) + dist - Number(spot.rating || 4) * 120;
      if (score < bestScore) {
        bestScore = score;
        chosenIdx = i;
      }
    }

    if (chosenIdx === -1) {
      break;
    }

    const spot = remaining.splice(chosenIdx, 1)[0];
    const distFromPrev =
      scheduled.length === 0
        ? 0
        : Math.round(haversineMeters(currentCoords[0], currentCoords[1], spot.coords[0], spot.coords[1]));
    const moveMode = distFromPrev === 0 ? 'shuttle-drop' : distFromPrev <= 1200 ? 'walk' : 'taxi-or-shuttle';
    const travelMins =
      distFromPrev === 0
        ? 0
        : moveMode === 'walk'
          ? Math.max(3, Math.round(distFromPrev / WALK_METERS_PER_MIN))
          : Math.max(8, Math.round(distFromPrev / 350));

    const arrivalMin = currentMin + travelMins;
    const dwellMins = spot.category === 'buffet' ? Math.max(baseDwell, 110) : baseDwell;
    const departMin = arrivalMin + dwellMins;
    const openCheck = checkSpotOpen(spot.hours, targetDayIndex, arrivalMin);
    const nearestStop = findNearestStop(config, spot.coords, spot.busRoute || null);

    scheduled.push({
      step: scheduled.length + 1,
      id: spot.id,
      name: spot.name,
      cantoneseName: spot.cn || '',
      emoji: spot.emoji,
      category: spot.category || 'dining',
      zone: spot.zone,
      rating: spot.rating,
      arrivalTime: formatMinutesAsHHMM(arrivalMin),
      departureTime: formatMinutesAsHHMM(departMin),
      dwellMins,
      transferFromPrevious:
        scheduled.length === 0
          ? { mode: outboundPlan.mode, note: spot.shuttleTip }
          : { mode: moveMode, distanceMeters: distFromPrev, estimatedMins: travelMins },
      nearestShuttleStop: nearestStop,
      openStatus: openCheck,
      cantoneseDishes: spot.dishes,
      address: spot.address,
      hours: spot.hours,
      googleMapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
        `${spot.name} ${config.locale.mapsRegion || ''}`.trim()
      )}`,
      youtubeUrl: spot.videoId ? `https://www.youtube.com/watch?v=${spot.videoId}` : null,
    });

    currentMin = departMin;
    currentCoords = spot.coords;
  }

  // Report any must-include spots that could not be scheduled (e.g. closed on target day/window)
  const scheduledIds = new Set(scheduled.map((s) => s.id));
  for (const s of mustSpots) {
    if (!scheduledIds.has(s.id)) {
      const chk = checkSpotOpen(s.hours, targetDayIndex, requestedStartMin);
      skippedClosed.push({ id: s.id, name: s.name, cn: s.cn, reason: chk.reason });
      warnings.push(`Must-include spot "${s.name} (${s.cn})" skipped: ${chk.reason}`);
    }
  }

  // Recommend return shuttle back to property hub
  const lastSpot = scheduled[scheduled.length - 1];
  const returnRouteId = lastSpot?.nearestShuttleStop?.routeId || primaryRoute?.id;
  const returnRoute = config.routes.find((r) => r.id === returnRouteId) || primaryRoute;

  let returnPlan = null;
  if (returnRoute) {
    const runningToday = returnRoute.departures
      .map(normalizeDeparture)
      .filter((d) => d.minutes !== null && isDepartureActiveOnDay(d, targetDayIndex));
    const nextReturn = runningToday.find((d) => d.minutes >= currentMin - 10);
    const lastReturn = runningToday[runningToday.length - 1];

    if (nextReturn) {
      returnPlan = {
        mode: 'property-shuttle',
        routeId: returnRoute.id,
        routeName: returnRoute.name,
        suggestedHubDepartureCycle: nextReturn.label,
        lastBusOfDay: lastReturn?.label || null,
        note: `Shuttle loops return to ${config.property.hubReturnLabel || config.property.hubName}. Note: listed times are departures from ${config.property.hubName}; allow ~15–25 mins for the bus to reach your return stop.`,
      };
    } else {
      warnings.push(
        `Itinerary finishes at ${formatMinutesAsHHMM(currentMin)}, after the last ${returnRoute.name} departure (${lastReturn?.label || 'N/A'}). Plan to return to ${config.property.hubName} by taxi.`
      );
      returnPlan = {
        mode: 'taxi',
        lastBusOfDay: lastReturn?.label || null,
        note: `Past the last ${returnRoute.name} departure (${lastReturn?.label || 'N/A'}); take a taxi back to ${config.property.hubName}.`,
      };
    }
  }

  return {
    property: config.property.hubName,
    timeZone,
    dayOfWeek: targetDayLabel,
    requestedWindow: {
      start: formatMinutesAsHHMM(requestedStartMin),
      endTarget: formatMinutesAsHHMM(endLimitMin),
      pacing,
    },
    outbound: outboundPlan,
    stops: scheduled,
    returnToHub: returnPlan,
    skippedClosedMustInclude: skippedClosed,
    warnings,
  };
}
