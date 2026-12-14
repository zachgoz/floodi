/**
 * Annual King Tide & Lunar Calendar Data Engine
 *
 * Combines:
 *  1. Full-year NOAA CO-OPS high/low astronomical tide predictions (phase-shifted per site)
 *  2. Deterministic Meeus lunar phase & perigee ephemeris
 *  3. Live 21-day FloodCast operational/extended forecast impact overlay
 *  4. Long-range seasonal King Tide risk classification & RFC 5545 (.ics) export
 */

import type { ChallengerOutlookDocument, ChallengerPoint } from 'src/components/dashboard/useChallengerOutlook';
import type { LocationConfig } from 'src/components/Tab2/types';
import {
  getAnnualLunarEvents,
  getLunarEventsWithBuffer,
  getMoonPhaseForDate,
  toEtDateKey,
  type DailyMoonInfo,
  type LunarEvent,
} from './lunarEphemeris';

export interface HiLoTideEvent {
  tIso: string;
  tMs: number;
  dateKey: string;
  heightFt: number;
  type: 'H' | 'L';
}

export type CalendarImpactTier = 'operational' | 'outlook' | 'seasonal';
export type CalendarFloodSeverity = 'none' | 'watch' | 'minor' | 'moderate' | 'major' | 'extreme';

export interface DayForecastOverlay {
  tier: CalendarImpactTier;
  predictedPeakFt: number;
  predictedPeakAtIso: string;
  predictedPeakAtMs: number;
  lowerFt: number;
  upperFt: number;
  predictedSurgeFt: number;
  severity: CalendarFloodSeverity;
  floodStartIso: string | null;
  floodEndIso: string | null;
  floodDurationMinutes: number;
  primaryDriverLabel: string | null;
}

export interface CalendarDayModel {
  dateKey: string;
  year: number;
  month: number; // 0-indexed (0..11)
  day: number;   // 1..31
  isToday: boolean;
  isPast: boolean;
  highTides: HiLoTideEvent[];
  lowTides: HiLoTideEvent[];
  maxAstroHighFt: number | null;
  maxAstroHighAtIso: string | null;
  minAstroLowFt: number | null;
  moon: DailyMoonInfo;
  /** True for Perigean Spring Tide windows matching NC King Tides / Sunny Day Flooding orange tier */
  isKingTide: boolean;
  /** True for elevated spring/seasonal tides matching NC King Tides / Sunny Day Flooding blue tier */
  isHigherLowerWater: boolean;
  /** Seasonal sunny-day risk label aligned with NC King Tides 2-tier astronomical classification */
  seasonalRisk: 'king_tide' | 'higher_lower' | 'normal';
  /** Live FloodCast impact overlay when covered by the active 21-day forecast */
  forecast: DayForecastOverlay | null;
  /** Unified headline peak ft (live predicted peak when available, otherwise astro high tide) */
  displayPeakFt: number | null;
  /** Unified visual status for calendar grid badges & sorting */
  badgeLevel: 'extreme' | 'major' | 'moderate' | 'minor' | 'watch' | 'king_tide' | 'higher_lower' | 'normal';
}

export interface KingTideWindow {
  id: string;
  /** 'king_tide' (Orange Perigean Spring), 'higher_lower' (Blue Higher & Lower Water), or 'flood' (storm-driven) */
  kind: 'king_tide' | 'higher_lower' | 'flood';
  startDateKey: string;
  endDateKey: string;
  dayCount: number;
  days: CalendarDayModel[];
  peakAstroFt: number;
  peakAstroDateKey: string;
  peakForecastFt: number | null;
  highestSeverity: CalendarFloodSeverity;
  lunarAlignmentLabel: string;
  isPast: boolean;
  hasLiveForecast: boolean;
}

export interface AnnualCalendarModel {
  year: number;
  locationId: string;
  kingTideThresholdFt: number;
  higherLowerThresholdFt: number;
  minorThresholdFt: number;
  daysByKey: Record<string, CalendarDayModel>;
  orderedDays: CalendarDayModel[];
  lunarEvents: LunarEvent[];
  /** Perigean Spring King Tide windows (plus any active storm flood windows) */
  kingTideWindows: KingTideWindow[];
  /** Expected Higher & Lower Water event windows (blue tier) */
  higherLowerWindows: KingTideWindow[];
  /** Combined chronological list of both King Tide & Higher/Lower Water windows */
  allHighWaterWindows: KingTideWindow[];
  nextKingTideWindow: KingTideWindow | null;
}

const NOAA_BASE = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter';
const STORAGE_PREFIX = 'floodi.annualHiLo.v1.';
const memoryCache = new Map<string, HiLoTideEvent[]>();

/** Site-specific phase shift relative to NOAA reference station (minutes). */
export function getStationPhaseShiftMinutes(locationId: string): number {
  return locationId === 'carolina-beach' ? 60 : 0;
}

/** Parses NOAA CO-OPS interval=hilo JSON payload with station phase shift applied. */
export function parseNoaaHiLoPredictions(
  predictions: Array<{ t?: string; v?: string; type?: string }> | undefined | null,
  phaseShiftMinutes = 0
): HiLoTideEvent[] {
  if (!Array.isArray(predictions) || predictions.length === 0) return [];
  const shiftMs = Number.isFinite(phaseShiftMinutes) ? phaseShiftMinutes * 60_000 : 0;
  const out: HiLoTideEvent[] = [];

  for (const row of predictions) {
    if (!row || typeof row.t !== 'string' || typeof row.v !== 'string') continue;
    if (row.type !== 'H' && row.type !== 'L') continue;
    if (!/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/.test(row.t.trim())) continue;
    const heightFt = parseFloat(row.v);
    if (!Number.isFinite(heightFt) || Math.abs(heightFt) > 40) continue;
    const rawMs = Date.parse(row.t.trim().replace(/\s+/, 'T') + ':00Z');
    if (!Number.isFinite(rawMs)) continue;
    const tMs = rawMs + shiftMs;
    const dateKey = toEtDateKey(tMs);
    if (!dateKey) continue;
    out.push({
      tIso: new Date(tMs).toISOString(),
      tMs,
      dateKey,
      heightFt: Math.round(heightFt * 1000) / 1000,
      type: row.type,
    });
  }

  out.sort((a, b) => a.tMs - b.tMs);
  return out;
}

function readCachedHiLo(cacheKey: string): HiLoTideEvent[] | null {
  if (memoryCache.has(cacheKey)) return memoryCache.get(cacheKey)!;
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + cacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length < 300) {
      window.localStorage.removeItem(STORAGE_PREFIX + cacheKey);
      return null;
    }
    const valid = parsed.every(
      item =>
        item &&
        typeof item === 'object' &&
        typeof (item as HiLoTideEvent).tMs === 'number' &&
        Number.isFinite((item as HiLoTideEvent).tMs) &&
        typeof (item as HiLoTideEvent).heightFt === 'number' &&
        Number.isFinite((item as HiLoTideEvent).heightFt) &&
        typeof (item as HiLoTideEvent).dateKey === 'string' &&
        ((item as HiLoTideEvent).type === 'H' || (item as HiLoTideEvent).type === 'L')
    );
    if (!valid) {
      window.localStorage.removeItem(STORAGE_PREFIX + cacheKey);
      return null;
    }
    memoryCache.set(cacheKey, parsed as HiLoTideEvent[]);
    return parsed as HiLoTideEvent[];
  } catch {
    try {
      window.localStorage.removeItem(STORAGE_PREFIX + cacheKey);
    } catch {
      /* ignore storage errors */
    }
    return null;
  }
}

function writeCachedHiLo(cacheKey: string, events: HiLoTideEvent[]): void {
  memoryCache.set(cacheKey, events);
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_PREFIX + cacheKey, JSON.stringify(events));
  } catch {
    /* ignore quota errors */
  }
}

export function clearAnnualHiLoCache(): void {
  memoryCache.clear();
}

/**
 * Fetches full-year NOAA CO-OPS high/low astronomical tide predictions in a single request
 * (with ±1 day buffer for UTC->ET year boundaries) and caches locally.
 */
export async function fetchAnnualNoaaHiLo(
  stationId: string,
  year: number,
  phaseShiftMinutes: number,
  signal?: AbortSignal
): Promise<HiLoTideEvent[]> {
  if (!stationId || !Number.isInteger(year) || year < 1950 || year > 2100) return [];
  const cacheKey = `${stationId}_${year}_${phaseShiftMinutes}`;
  const cached = readCachedHiLo(cacheKey);
  if (cached) return cached;

  const beginDate = `${year - 1}1231`;
  const endDate = `${year + 1}0102`;
  const params = new URLSearchParams({
    begin_date: beginDate,
    end_date: endDate,
    station: stationId,
    product: 'predictions',
    datum: 'MLLW',
    time_zone: 'gmt',
    interval: 'hilo',
    units: 'english',
    format: 'json',
  });

  const res = await fetch(`${NOAA_BASE}?${params.toString()}`, { signal, mode: 'cors' });
  if (!res.ok) {
    throw new Error(`NOAA annual tide predictions failed (HTTP ${res.status})`);
  }
  const json = (await res.json()) as {
    predictions?: Array<{ t?: string; v?: string; type?: string }>;
    error?: { message?: string };
  };
  if (json.error?.message) {
    throw new Error(`NOAA API error: ${json.error.message}`);
  }

  const parsed = parseNoaaHiLoPredictions(json.predictions, phaseShiftMinutes).filter(ev =>
    ev.dateKey.startsWith(`${year}-`)
  );
  if (parsed.length > 0) {
    writeCachedHiLo(cacheKey, parsed);
  }
  return parsed;
}

function classifySeverity(
  peakFt: number,
  upperFt: number,
  thresholds: LocationConfig['thresholds']
): CalendarFloodSeverity {
  if (peakFt >= thresholds.extreme) return 'extreme';
  if (peakFt >= thresholds.major) return 'major';
  if (peakFt >= thresholds.moderate) return 'moderate';
  if (peakFt >= thresholds.minor) return 'minor';
  if (upperFt >= thresholds.minor) return 'watch';
  return 'none';
}

const SEVERITY_RANK: Record<CalendarFloodSeverity, number> = {
  none: 0,
  watch: 1,
  minor: 2,
  moderate: 3,
  major: 4,
  extreme: 5,
};

function dominantDriverLabel(pt: ChallengerPoint): string | null {
  const d = pt.drivers;
  if (!d) return null;
  const candidates: Array<{ label: string; val: number }> = [
    { label: 'Ocean Surge', val: d.oceanSurgeFt },
    { label: 'Wind Setup', val: d.windSetupFt },
    { label: 'Cape Fear River', val: d.riverFlowFt },
    { label: 'Rainfall Runoff', val: d.rainfallRunoffFt },
  ];
  const top = candidates.reduce((a, b) => (b.val > a.val ? b : a));
  if (top.val >= 0.25) return `${top.label} (+${(Math.round(top.val * 10) / 10).toFixed(1)} ft)`;
  if (pt.residualFt >= 0.35) return `Subtidal Surge (+${(Math.round(pt.residualFt * 10) / 10).toFixed(1)} ft)`;
  return null;
}

/** Computes exact start/end ET flood crossing window around a day's predicted peak. */
function extractFloodWindowForDay(
  dayPoints: Array<{ pt: ChallengerPoint; tMs: number }>,
  allSorted: Array<{ pt: ChallengerPoint; tMs: number }>,
  thresholdFt: number
): { startIso: string | null; endIso: string | null; durationMinutes: number } {
  const peakEntry = dayPoints.reduce((a, b) => (b.pt.totalFt > a.pt.totalFt ? b : a));
  if (peakEntry.pt.totalFt < thresholdFt) {
    return { startIso: null, endIso: null, durationMinutes: 0 };
  }
  const peakIdx = allSorted.findIndex(x => x.tMs === peakEntry.tMs);
  if (peakIdx < 0) {
    return { startIso: peakEntry.pt.t, endIso: peakEntry.pt.t, durationMinutes: 30 };
  }

  let startIdx = peakIdx;
  while (startIdx > 0 && allSorted[startIdx - 1].pt.totalFt >= thresholdFt) {
    startIdx--;
  }
  let endIdx = peakIdx;
  while (endIdx < allSorted.length - 1 && allSorted[endIdx + 1].pt.totalFt >= thresholdFt) {
    endIdx++;
  }

  const startMs = allSorted[startIdx].tMs;
  const endMs = allSorted[endIdx].tMs;
  const durationMinutes = Math.max(30, Math.round((endMs - startMs) / 60_000));
  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    durationMinutes,
  };
}

function buildAllDateKeysForYear(year: number): Array<{ dateKey: string; month: number; day: number }> {
  const keys: Array<{ dateKey: string; month: number; day: number }> = [];
  for (let m = 0; m < 12; m++) {
    const daysInMonth = new Date(Date.UTC(year, m + 1, 0)).getUTCDate();
    for (let d = 1; d <= daysInMonth; d++) {
      const mm = String(m + 1).padStart(2, '0');
      const dd = String(d).padStart(2, '0');
      keys.push({ dateKey: `${year}-${mm}-${dd}`, month: m, day: d });
    }
  }
  return keys;
}

/**
 * Pure builder combining annual NOAA Hi/Lo tides, Meeus lunar events, and live FloodCast
 * 21-day operational/outlook forecast into a complete, lossless annual calendar model.
 */
export function buildAnnualCalendarModel(params: {
  year: number;
  location: LocationConfig;
  hiLoEvents: HiLoTideEvent[];
  challenger: ChallengerOutlookDocument | null;
  now?: Date;
}): AnnualCalendarModel {
  const { year, location, hiLoEvents, challenger } = params;
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const todayKey = toEtDateKey(nowMs);
  const thresholds = location.thresholds;

  const lunarEventsBuffered = getLunarEventsWithBuffer(year);
  const lunarEvents = getAnnualLunarEvents(year);

  // Index Hi/Lo events by ET dateKey
  const highsByDay = new Map<string, HiLoTideEvent[]>();
  const lowsByDay = new Map<string, HiLoTideEvent[]>();
  for (const ev of hiLoEvents) {
    if (!ev.dateKey.startsWith(`${year}-`)) continue;
    const bucket = ev.type === 'H' ? highsByDay : lowsByDay;
    const list = bucket.get(ev.dateKey) ?? [];
    list.push(ev);
    bucket.set(ev.dateKey, list);
  }

  // Dynamic station-agnostic two-tier astronomical thresholds matching NC King Tides / Sunny Day Flooding:
  //  - King Tide (orange): top ~13% of daily astro highs (p87) during a Perigean Spring Tide alignment (<= 72h gap)
  //  - Expected Higher & Lower Water (blue): top ~30% of daily astro highs (p70) outside King Tide days
  const dailyMaxHighs: number[] = [];
  for (const list of highsByDay.values()) {
    if (list.length) {
      dailyMaxHighs.push(Math.max(...list.map(x => x.heightFt)));
    }
  }
  dailyMaxHighs.sort((a, b) => b - a);
  const annualMaxHigh = dailyMaxHighs.length ? dailyMaxHighs[0] : thresholds.minor;
  const p87High =
    dailyMaxHighs.length >= 30
      ? Math.max(dailyMaxHighs[Math.floor(dailyMaxHighs.length * 0.13)], annualMaxHigh - 0.62)
      : thresholds.minor - 0.5;
  const p70High =
    dailyMaxHighs.length >= 30
      ? Math.max(dailyMaxHighs[Math.floor(dailyMaxHighs.length * 0.32)], annualMaxHigh - 0.96)
      : thresholds.minor - 0.82;
  const kingTideThresholdFt = Math.round(p87High * 100) / 100;
  const higherLowerThresholdFt = Math.round(Math.min(p70High, kingTideThresholdFt - 0.15) * 100) / 100;

  // Index live 21-day challenger points by ET dateKey (only when matching this location!)
  const challengerByDay = new Map<string, Array<{ pt: ChallengerPoint; tMs: number }>>();
  const allChallengerSorted: Array<{ pt: ChallengerPoint; tMs: number }> = [];
  if (challenger && challenger.locationId === location.id && Array.isArray(challenger.points)) {
    for (const pt of challenger.points) {
      const tMs = Date.parse(pt.t);
      if (!Number.isFinite(tMs) || !Number.isFinite(pt.totalFt)) continue;
      allChallengerSorted.push({ pt, tMs });
    }
    allChallengerSorted.sort((a, b) => a.tMs - b.tMs);
    for (const entry of allChallengerSorted) {
      const dk = toEtDateKey(entry.tMs);
      if (!dk.startsWith(`${year}-`)) continue;
      const list = challengerByDay.get(dk) ?? [];
      list.push(entry);
      challengerByDay.set(dk, list);
    }
  }

  const allDates = buildAllDateKeysForYear(year);
  const daysByKey: Record<string, CalendarDayModel> = {};
  const orderedDays: CalendarDayModel[] = [];

  for (const { dateKey, month, day } of allDates) {
    const highTides = highsByDay.get(dateKey) ?? [];
    const lowTides = lowsByDay.get(dateKey) ?? [];
    const topHigh = highTides.length
      ? highTides.reduce((a, b) => (b.heightFt > a.heightFt ? b : a))
      : null;
    const minLow = lowTides.length
      ? lowTides.reduce((a, b) => (b.heightFt < a.heightFt ? b : a))
      : null;
    const maxAstroHighFt = topHigh ? topHigh.heightFt : null;
    const maxAstroHighAtIso = topHigh ? topHigh.tIso : null;
    const minAstroLowFt = minLow ? minLow.heightFt : null;

    const moon = getMoonPhaseForDate(dateKey, lunarEventsBuffered);

    // Tier 1 (Orange): Perigean Spring King Tide (Perigee within 72h of New/Full Moon + astro peak >= p87)
    const isKingTide =
      maxAstroHighFt !== null &&
      moon.isPerigeanSpringWindow &&
      maxAstroHighFt >= kingTideThresholdFt;

    // Tier 2 (Blue): Expected Higher & Lower Water Event (elevated spring/seasonal tides >= p70)
    const isHigherLowerWater =
      !isKingTide && maxAstroHighFt !== null && maxAstroHighFt >= higherLowerThresholdFt;

    const seasonalRisk: 'king_tide' | 'higher_lower' | 'normal' = isKingTide
      ? 'king_tide'
      : isHigherLowerWater
      ? 'higher_lower'
      : 'normal';

    const isToday = dateKey === todayKey;
    const isPast = dateKey < todayKey;

    // Live FloodCast impact overlay if covered by challenger points (and >= today)
    let forecast: DayForecastOverlay | null = null;
    const dayPts = challengerByDay.get(dateKey);
    if (dayPts && dayPts.length >= 2 && !isPast) {
      const peakEntry = dayPts.reduce((a, b) => (b.pt.totalFt > a.pt.totalFt ? b : a));
      const leadDays = (peakEntry.tMs - nowMs) / 86_400_000;
      const tier: CalendarImpactTier = leadDays <= 4.25 ? 'operational' : 'outlook';
      const lowerFt = typeof peakEntry.pt.lowerFt === 'number' ? peakEntry.pt.lowerFt : peakEntry.pt.totalFt - 0.35;
      const upperFt = typeof peakEntry.pt.upperFt === 'number' ? peakEntry.pt.upperFt : peakEntry.pt.totalFt + 0.35;
      const severity = classifySeverity(peakEntry.pt.totalFt, upperFt, thresholds);
      const floodWin = extractFloodWindowForDay(dayPts, allChallengerSorted, thresholds.minor);

      forecast = {
        tier,
        predictedPeakFt: Math.round(peakEntry.pt.totalFt * 100) / 100,
        predictedPeakAtIso: peakEntry.pt.t,
        predictedPeakAtMs: peakEntry.tMs,
        lowerFt: Math.round(lowerFt * 100) / 100,
        upperFt: Math.round(upperFt * 100) / 100,
        predictedSurgeFt: Math.round(peakEntry.pt.residualFt * 100) / 100,
        severity,
        floodStartIso: floodWin.startIso,
        floodEndIso: floodWin.endIso,
        floodDurationMinutes: floodWin.durationMinutes,
        primaryDriverLabel: dominantDriverLabel(peakEntry.pt),
      };
    }

    const displayPeakFt = forecast ? forecast.predictedPeakFt : maxAstroHighFt;

    let badgeLevel: CalendarDayModel['badgeLevel'] = 'normal';
    if (forecast && forecast.severity !== 'none') {
      badgeLevel = forecast.severity;
    } else if (isKingTide) {
      badgeLevel = 'king_tide';
    } else if (isHigherLowerWater) {
      badgeLevel = 'higher_lower';
    }

    const model: CalendarDayModel = {
      dateKey,
      year,
      month,
      day,
      isToday,
      isPast,
      highTides,
      lowTides,
      maxAstroHighFt,
      maxAstroHighAtIso,
      minAstroLowFt,
      moon,
      isKingTide,
      isHigherLowerWater,
      seasonalRisk,
      forecast,
      displayPeakFt,
      badgeLevel,
    };
    daysByKey[dateKey] = model;
    orderedDays.push(model);
  }

  // Helper to group contiguous runs of days into scannable multi-day windows
  const buildWindowsForPredicate = (
    predicate: (d: CalendarDayModel) => boolean,
    kind: KingTideWindow['kind']
  ): KingTideWindow[] => {
    const windows: KingTideWindow[] = [];
    let currentRun: CalendarDayModel[] = [];

    const flush = () => {
      if (!currentRun.length) return;
      const days = currentRun;
      currentRun = [];

      const peakAstroDay = days.reduce((a, b) =>
        (b.maxAstroHighFt ?? -99) > (a.maxAstroHighFt ?? -99) ? b : a
      );
      const forecastDays = days.filter(d => d.forecast !== null);
      const peakForecastFt = forecastDays.length
        ? Math.max(...forecastDays.map(d => d.forecast!.predictedPeakFt))
        : null;

      let highestSeverity: CalendarFloodSeverity = 'none';
      for (const d of forecastDays) {
        if (SEVERITY_RANK[d.forecast!.severity] > SEVERITY_RANK[highestSeverity]) {
          highestSeverity = d.forecast!.severity;
        }
      }

      const startIdx = orderedDays.findIndex(d => d.dateKey === days[0].dateKey);
      const endIdx = orderedDays.findIndex(d => d.dateKey === days[days.length - 1].dateKey);
      const nearbySlice = orderedDays.slice(Math.max(0, startIdx - 3), Math.min(orderedDays.length, endIdx + 4));
      const nearbyEvents = nearbySlice.flatMap(d => d.moon.events);
      const hasFull = nearbyEvents.some(e => e.type === 'full_moon');
      const hasNew = nearbyEvents.some(e => e.type === 'new_moon');
      const hasPerigee = nearbyEvents.some(e => e.type === 'perigee');
      const hasSuper = nearbyEvents.some(e => e.isSupermoon);

      let lunarAlignmentLabel = kind === 'higher_lower' ? 'Seasonal High-Range Tide' : 'Spring Tide';
      if (kind === 'king_tide' && hasFull && hasPerigee) {
        lunarAlignmentLabel = hasSuper ? 'Super Full Moon + Perigee' : 'Full Moon + Perigee';
      } else if (kind === 'king_tide' && hasNew && hasPerigee) {
        lunarAlignmentLabel = hasSuper ? 'Super New Moon + Perigee' : 'New Moon + Perigee';
      } else if (hasFull) {
        lunarAlignmentLabel = 'Full Moon Spring Tide';
      } else if (hasNew) {
        lunarAlignmentLabel = 'New Moon Spring Tide';
      } else if (hasPerigee) {
        lunarAlignmentLabel = 'Lunar Perigee Tide';
      } else if (highestSeverity !== 'none') {
        lunarAlignmentLabel = 'Coastal Surge Event';
      }

      windows.push({
        id: `${kind}_${days[0].dateKey}_${days[days.length - 1].dateKey}`,
        kind: kind === 'king_tide' && !days.some(d => d.isKingTide) ? 'flood' : kind,
        startDateKey: days[0].dateKey,
        endDateKey: days[days.length - 1].dateKey,
        dayCount: days.length,
        days,
        peakAstroFt: peakAstroDay.maxAstroHighFt ?? 0,
        peakAstroDateKey: peakAstroDay.dateKey,
        peakForecastFt,
        highestSeverity,
        lunarAlignmentLabel,
        isPast: days[days.length - 1].isPast,
        hasLiveForecast: forecastDays.length > 0,
      });
    };

    for (const d of orderedDays) {
      if (predicate(d)) currentRun.push(d);
      else flush();
    }
    flush();
    return windows;
  };

  const kingTideWindows = buildWindowsForPredicate(
    d =>
      d.isKingTide ||
      (d.forecast !== null &&
        (d.forecast.severity === 'minor' ||
          d.forecast.severity === 'moderate' ||
          d.forecast.severity === 'major' ||
          d.forecast.severity === 'extreme')),
    'king_tide'
  );

  const higherLowerWindows = buildWindowsForPredicate(
    d =>
      d.isHigherLowerWater &&
      !(
        d.forecast !== null &&
        (d.forecast.severity === 'minor' ||
          d.forecast.severity === 'moderate' ||
          d.forecast.severity === 'major' ||
          d.forecast.severity === 'extreme')
      ),
    'higher_lower'
  );

  const allHighWaterWindows = [...kingTideWindows, ...higherLowerWindows].sort((a, b) =>
    a.startDateKey.localeCompare(b.startDateKey)
  );

  const nextKingTideWindow = kingTideWindows.find(w => !w.isPast) ?? null;

  return {
    year,
    locationId: location.id,
    kingTideThresholdFt,
    higherLowerThresholdFt,
    minorThresholdFt: thresholds.minor,
    daysByKey,
    orderedDays,
    lunarEvents,
    kingTideWindows,
    higherLowerWindows,
    allHighWaterWindows,
    nextKingTideWindow,
  };
}

function formatIcsUtc(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

/** Generates a standards-compliant RFC 5545 .ics calendar file for a day's peak tide/flood window. */
export function buildKingTideIcs(day: CalendarDayModel, locationName: string): string {
  const peakIso = day.forecast?.predictedPeakAtIso ?? day.maxAstroHighAtIso;
  const peakMs = peakIso ? Date.parse(peakIso) : Date.parse(`${day.dateKey}T12:00:00Z`);
  const startMs = day.forecast?.floodStartIso ? Date.parse(day.forecast.floodStartIso) : peakMs - 90 * 60_000;
  const endMs = day.forecast?.floodEndIso ? Date.parse(day.forecast.floodEndIso) : peakMs + 90 * 60_000;

  const peakLabel = day.forecast
    ? `${day.forecast.predictedPeakFt.toFixed(2)} ft MLLW (${day.forecast.severity.toUpperCase()})`
    : day.maxAstroHighFt !== null
    ? `${day.maxAstroHighFt.toFixed(2)} ft MLLW (Astronomical)`
    : 'High Tide';

  const summary = day.forecast && day.forecast.severity !== 'none'
    ? `FloodCast: ${day.forecast.severity.toUpperCase()} Tide Alert (${peakLabel}) - ${locationName}`
    : `FloodCast: King Tide Watch (${peakLabel}) - ${locationName}`;

  const description = [
    `Location: ${locationName}`,
    `Peak Water Level: ${peakLabel}`,
    `Lunar Phase: ${day.moon.phaseName} (${day.moon.illuminationPct}%)`,
    day.isKingTide ? 'King Tide Window: Elevated sunny-day nuisance flooding possible on low-lying roads.' : '',
    'Live updates: https://floodcastwebapp.web.app/calendar',
  ]
    .filter(Boolean)
    .join('\\n');

  const uid = `floodcast-${day.dateKey}-${locationName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}@floodcastwebapp.web.app`;

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//FloodCast//King Tide Calendar//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${formatIcsUtc(Date.now())}`,
    `DTSTART:${formatIcsUtc(startMs)}`,
    `DTEND:${formatIcsUtc(Math.max(endMs, startMs + 30 * 60_000))}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${description}`,
    `LOCATION:${locationName}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}
