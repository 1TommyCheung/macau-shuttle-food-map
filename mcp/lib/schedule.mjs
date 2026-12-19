const WEEKDAY_MAP = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

export const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function parseDayOfWeek(input) {
  if (input === undefined || input === null || input === '') return null;
  if (typeof input === 'number' && input >= 0 && input <= 6) return input;
  const key = String(input).trim().toLowerCase();
  if (key in WEEKDAY_MAP) return WEEKDAY_MAP[key];
  return null;
}

export function parseHHMM(str) {
  if (!str) return null;
  const m = String(str).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function formatMinutesAsHHMM(totalMins) {
  const wrapped = ((Math.round(totalMins) % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getDestinationNow(timeZone) {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const h = Number(parts.hour) % 24;
  const m = Number(parts.minute);
  const s = Number(parts.second);
  const dayIndex = WEEKDAY_MAP[parts.weekday.toLowerCase()] ?? now.getDay();
  return {
    isoDate: `${parts.year}-${parts.month}-${parts.day}`,
    timeStr: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`,
    hhmm: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`,
    dayIndex,
    dayLabel: DAY_LABELS[dayIndex],
    minutesOfDay: h * 60 + m,
    totalSeconds: h * 3600 + m * 60 + s,
  };
}

export function normalizeDeparture(entry) {
  if (typeof entry === 'string') {
    const time = entry.slice(0, 5);
    const tagMatch = entry.match(/\(([^)]+)\)/);
    return {
      time,
      minutes: parseHHMM(time),
      tag: tagMatch ? tagMatch[1] : null,
      days: 'daily',
      label: entry,
    };
  }
  const days = entry.days || 'daily';
  const label = entry.tag ? `${entry.time} (${entry.tag})` : entry.time;
  return {
    time: entry.time,
    minutes: parseHHMM(entry.time),
    tag: entry.tag || null,
    days,
    label,
  };
}

export function isDepartureActiveOnDay(dep, dayIndex) {
  if (dep.days === 'weekday') return dayIndex >= 1 && dayIndex <= 5;
  if (dep.days === 'weekend') return dayIndex === 0 || dayIndex === 6;
  return true;
}

/**
 * Returns upcoming departures for a route relative to a target time & day in destination timezone.
 */
export function getUpcomingDepartures(route, { timeZone, atTime, dayOfWeek, count = 5 } = {}) {
  const now = getDestinationNow(timeZone);
  const targetDayIndex = parseDayOfWeek(dayOfWeek) ?? now.dayIndex;
  const parsedMin = parseHHMM(atTime);
  const targetTotalSec = parsedMin !== null ? parsedMin * 60 : now.totalSeconds;

  const deps = route.departures.map(normalizeDeparture).filter((d) => d.minutes !== null);
  const todayRunning = deps.filter((d) => isDepartureActiveOnDay(d, targetDayIndex));
  const lastOfTargetDay = todayRunning.length ? todayRunning[todayRunning.length - 1] : null;

  const upcoming = [];
  for (let dayOffset = 0; dayOffset <= 7 && upcoming.length < count; dayOffset++) {
    const dayIdx = (targetDayIndex + dayOffset) % 7;
    const dayTrips = deps.filter((d) => isDepartureActiveOnDay(d, dayIdx));

    for (let i = 0; i < dayTrips.length && upcoming.length < count; i++) {
      const dep = dayTrips[i];
      const depSec = dep.minutes * 60;
      if (dayOffset === 0 && depSec < targetTotalSec) continue;

      const diffSec =
        dayOffset === 0 ? depSec - targetTotalSec : dayOffset * 86400 - targetTotalSec + depSec;

      upcoming.push({
        time: dep.time,
        label: dep.label,
        tag: dep.tag,
        days: dep.days,
        dayOffset,
        dayLabel: DAY_LABELS[dayIdx],
        minutesUntil: Math.ceil(diffSec / 60),
        isLastOfDay: i === dayTrips.length - 1,
      });
    }
  }

  return {
    routeId: route.id,
    routeName: route.name,
    localName: route.localName || '',
    evaluatedAt: {
      timeZone,
      dayLabel: DAY_LABELS[targetDayIndex],
      time: parsedMin !== null ? formatMinutesAsHHMM(parsedMin) : now.hhmm,
    },
    lastBusOfDay: lastOfTargetDay ? lastOfTargetDay.label : null,
    upcoming,
  };
}

function expandDayToken(token) {
  const clean = token.trim().toLowerCase();
  if (clean === 'daily' || clean === 'everyday') return [0, 1, 2, 3, 4, 5, 6];
  const rangeMatch = clean.match(/^([a-z]+)\s*[–—-]\s*([a-z]+)$/);
  if (rangeMatch) {
    const start = WEEKDAY_MAP[rangeMatch[1]];
    const end = WEEKDAY_MAP[rangeMatch[2]];
    if (start !== undefined && end !== undefined) {
      const days = [];
      let cur = start;
      for (let i = 0; i < 7; i++) {
        days.push(cur);
        if (cur === end) break;
        cur = (cur + 1) % 7;
      }
      return days;
    }
  }
  if (clean in WEEKDAY_MAP) return [WEEKDAY_MAP[clean]];
  return null;
}

function parseTimeWindows(text) {
  const windows = [];
  const regex = /(\d{1,2}:\d{2})\s*[–—-]\s*(\d{1,2}:\d{2})/g;
  let m;
  while ((m = regex.exec(text)) !== null) {
    const start = parseHHMM(m[1]);
    const end = parseHHMM(m[2]);
    if (start !== null && end !== null) {
      windows.push({ start, end, overnight: end <= start });
    }
  }
  return windows;
}

/**
 * Evaluates whether a spot is open at a given (dayIndex, minutesOfDay) from its human-readable hours string.
 * Supports daily schedules, closed-day parentheticals, split lunch/dinner shifts, and overnight wrap (e.g. 16:40 - 04:30).
 */
export function checkSpotOpen(hoursStr, dayIndex, minutesOfDay) {
  if (!hoursStr || typeof hoursStr !== 'string') {
    return { isOpen: null, reason: 'Hours not specified', rawHours: hoursStr || '' };
  }

  // Check explicit closed-day parenthetical e.g. "(Closed Wed)" or "(Closed Mon)"
  const closedMatch = hoursStr.match(/closed\s+([a-z,\s–—-]+)/i);
  if (closedMatch) {
    const closedTokens = closedMatch[1].split(/[,/&]+/);
    for (const tok of closedTokens) {
      const days = expandDayToken(tok.trim());
      if (days && days.includes(dayIndex)) {
        return {
          isOpen: false,
          reason: `Closed on ${DAY_LABELS[dayIndex]} (${hoursStr})`,
          rawHours: hoursStr,
        };
      }
    }
  }

  // Split into clauses by ';' or ',' when a new day token follows
  const sanitized = hoursStr.replace(/\([^)]*\)/g, '').trim();
  const clauses = sanitized
    .split(/;/)
    .flatMap((part) => part.split(/,\s*(?=(?:mon|tue|wed|thu|fri|sat|sun|daily)\b)/i))
    .map((s) => s.trim())
    .filter(Boolean);

  let matchedAnyDayRule = false;
  for (const clause of clauses) {
    const windows = parseTimeWindows(clause);
    if (!windows.length) continue;

    // Extract day prefix before first digit
    const prefix = clause.slice(0, clause.search(/\d/)).trim();
    let days = [0, 1, 2, 3, 4, 5, 6];
    if (prefix) {
      const tokens = prefix.split(/[,/&]+/).map((t) => t.trim()).filter(Boolean);
      const expanded = [];
      for (const t of tokens) {
        const d = expandDayToken(t);
        if (d) expanded.push(...d);
      }
      if (expanded.length) days = [...new Set(expanded)];
    }

    if (!days.includes(dayIndex)) continue;
    matchedAnyDayRule = true;

    for (const w of windows) {
      if (!w.overnight) {
        if (minutesOfDay >= w.start && minutesOfDay < w.end) {
          return {
            isOpen: true,
            reason: `Open (${formatMinutesAsHHMM(w.start)}–${formatMinutesAsHHMM(w.end)})`,
            rawHours: hoursStr,
          };
        }
      } else {
        // Overnight e.g. 16:40 -> 04:30 next day
        if (minutesOfDay >= w.start || minutesOfDay < w.end) {
          return {
            isOpen: true,
            reason: `Open overnight (${formatMinutesAsHHMM(w.start)}–${formatMinutesAsHHMM(w.end)})`,
            rawHours: hoursStr,
          };
        }
      }
    }
  }

  if (matchedAnyDayRule) {
    return {
      isOpen: false,
      reason: `Outside opening hours at ${formatMinutesAsHHMM(minutesOfDay)} on ${DAY_LABELS[dayIndex]} (${hoursStr})`,
      rawHours: hoursStr,
    };
  }

  // Fallback for strings with descriptive text (e.g., "Daily Brunch/Tea & Dinner 17:30 – 22:30")
  const fallbackWindows = parseTimeWindows(sanitized);
  if (fallbackWindows.length) {
    for (const w of fallbackWindows) {
      const inside = !w.overnight
        ? minutesOfDay >= w.start && minutesOfDay < w.end
        : minutesOfDay >= w.start || minutesOfDay < w.end;
      if (inside) {
        return { isOpen: true, reason: `Open (${hoursStr})`, rawHours: hoursStr };
      }
    }
    // If string mentions Brunch/Tea before evening dinner window, mark unknown rather than hard closed
    if (/brunch|breakfast|tea/i.test(hoursStr) && minutesOfDay >= 450 && minutesOfDay < 1050) {
      return {
        isOpen: true,
        reason: `Brunch/Tea service available (${hoursStr})`,
        rawHours: hoursStr,
      };
    }
    return {
      isOpen: false,
      reason: `Outside listed hours (${hoursStr})`,
      rawHours: hoursStr,
    };
  }

  return { isOpen: null, reason: `Check hours directly (${hoursStr})`, rawHours: hoursStr };
}
