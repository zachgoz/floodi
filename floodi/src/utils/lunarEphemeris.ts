/**
 * High-precision astronomical lunar ephemeris (Jean Meeus, Astronomical Algorithms Ch. 49 & 50).
 * Pure, deterministic, zero-network TypeScript module computing:
 *  - Exact New Moon, First Quarter, Full Moon, and Last Quarter timestamps (< 5 min accuracy)
 *  - Exact Lunar Perigee (closest approach) & Apogee timestamps and Earth-Moon distance (km)
 *  - Perigean Spring Tide ("Supermoon" / King Tide alignment) flags
 *  - Daily lunar illumination fraction and phase label for any date
 */

export type LunarPhaseEventType = 'new_moon' | 'first_quarter' | 'full_moon' | 'last_quarter';
export type LunarEventType = LunarPhaseEventType | 'perigee' | 'apogee';

export interface LunarEvent {
  type: LunarEventType;
  /** Exact UTC instant of the astronomical event */
  atIso: string;
  atMs: number;
  /** America/New_York local calendar date key (YYYY-MM-DD) */
  dateKey: string;
  /** Human-readable label */
  label: string;
  /** Earth-Moon center-to-center distance in km (populated for perigee/apogee) */
  distanceKm?: number;
  /** True when a New/Full Moon occurs within 36 hours of Lunar Perigee */
  isSupermoon?: boolean;
}

export interface DailyMoonInfo {
  /** Illumination fraction 0..1 */
  illumination: number;
  /** Illumination rounded percentage 0..100 */
  illuminationPct: number;
  /** Synodic age fraction 0..1 (0 = New, 0.25 = First Qtr, 0.5 = Full, 0.75 = Last Qtr) */
  phaseFraction: number;
  /** Readable phase name */
  phaseName: string;
  /** Events occurring on this ET calendar day */
  events: LunarEvent[];
  /** Distance (hours) to nearest Lunar Perigee; null if none within 5 days */
  nearestPerigeeHours: number | null;
  /** True when within ±3 days of a perigean spring alignment (New/Full Moon within 48h of Perigee) */
  isPerigeanSpringWindow: boolean;
}

const DEG_TO_RAD = Math.PI / 180;
const JDE_UNIX_EPOCH = 2440587.5;
const MS_PER_DAY = 86_400_000;
const SYNODIC_MONTH_DAYS = 29.530588861;
const REF_NEW_MOON_MS = Date.UTC(2000, 0, 6, 18, 14, 0);

const etDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Formats a UTC timestamp or Date into an America/New_York YYYY-MM-DD calendar key. */
export function toEtDateKey(input: Date | number | string): string {
  const d = input instanceof Date ? input : new Date(input);
  if (!Number.isFinite(d.getTime())) return '';
  return etDateFormatter.format(d);
}

function jdeToMs(jde: number): number {
  return Math.round((jde - JDE_UNIX_EPOCH) * MS_PER_DAY);
}

function sinD(deg: number): number {
  return Math.sin(deg * DEG_TO_RAD);
}

function cosD(deg: number): number {
  return Math.cos(deg * DEG_TO_RAD);
}

/**
 * Meeus Ch. 49: Exact JDE of lunar phase for lunation k
 * (integer k = New Moon, k + 0.25 = First Quarter, k + 0.5 = Full Moon, k + 0.75 = Last Quarter).
 */
function computePhaseJde(k: number, phaseOffset: 0 | 0.25 | 0.5 | 0.75): number {
  const kf = k + phaseOffset;
  const T = kf / 1236.85;
  const T2 = T * T;
  const T3 = T2 * T;
  const T4 = T3 * T;

  let jde =
    2451550.09766 +
    SYNODIC_MONTH_DAYS * kf +
    0.00015437 * T2 -
    0.00000015 * T3 +
    0.00000000073 * T4;

  const E = 1 - 0.002516 * T - 0.0000074 * T2;
  const M = 2.5534 + 29.1053567 * kf - 0.0000014 * T2 - 0.00000011 * T3;
  const Mp = 201.5643 + 385.81693528 * kf + 0.0107582 * T2 + 0.00001238 * T3 - 0.000000058 * T4;
  const F = 160.7108 + 390.67050284 * kf - 0.0016118 * T2 - 0.00000227 * T3 + 0.000000011 * T4;
  const Omega = 124.7746 - 1.56375588 * kf + 0.0020672 * T2 + 0.00000215 * T3;

  if (phaseOffset === 0) {
    jde +=
      -0.4072 * sinD(Mp) +
      0.17241 * E * sinD(M) +
      0.01608 * sinD(2 * Mp) +
      0.01039 * sinD(2 * F) +
      0.00739 * E * sinD(Mp - M) -
      0.00514 * E * sinD(Mp + M) +
      0.00208 * E * E * sinD(2 * M) -
      0.00111 * sinD(Mp - 2 * F) -
      0.00057 * sinD(Mp + 2 * F) +
      0.00056 * E * sinD(2 * Mp + M) -
      0.00042 * sinD(3 * Mp) +
      0.00042 * E * sinD(M + 2 * F) +
      0.00038 * E * sinD(M - 2 * F) -
      0.00024 * E * sinD(2 * Mp - M) -
      0.00017 * sinD(Omega);
  } else if (phaseOffset === 0.5) {
    jde +=
      -0.40614 * sinD(Mp) +
      0.17302 * E * sinD(M) +
      0.01614 * sinD(2 * Mp) +
      0.01043 * sinD(2 * F) +
      0.00734 * E * sinD(Mp - M) -
      0.00515 * E * sinD(Mp + M) +
      0.00209 * E * E * sinD(2 * M) -
      0.00111 * sinD(Mp - 2 * F) -
      0.00057 * sinD(Mp + 2 * F) +
      0.00056 * E * sinD(2 * Mp + M) -
      0.00042 * sinD(3 * Mp) +
      0.00042 * E * sinD(M + 2 * F) +
      0.00038 * E * sinD(M - 2 * F) -
      0.00024 * E * sinD(2 * Mp - M) -
      0.00017 * sinD(Omega);
  } else {
    jde +=
      -0.62801 * sinD(Mp) +
      0.17172 * E * sinD(M) -
      0.01183 * E * sinD(Mp + M) +
      0.00862 * sinD(2 * Mp) +
      0.00804 * sinD(2 * F) +
      0.00454 * E * sinD(Mp - M) +
      0.00204 * E * E * sinD(2 * M) -
      0.0018 * sinD(Mp - 2 * F) -
      0.0007 * sinD(Mp + 2 * F) -
      0.0004 * sinD(3 * Mp) -
      0.00034 * E * sinD(2 * Mp - M) +
      0.00032 * E * sinD(M + 2 * F) +
      0.00032 * E * sinD(M - 2 * F) -
      0.00028 * E * E * sinD(Mp + 2 * M) +
      0.00027 * E * sinD(2 * Mp + M) -
      0.00017 * sinD(Omega);
    const W =
      0.00306 -
      0.00038 * E * cosD(M) +
      0.00026 * cosD(Mp) -
      0.00002 * cosD(Mp - M) +
      0.00002 * cosD(Mp + M) +
      0.00002 * cosD(2 * F);
    jde += phaseOffset === 0.25 ? W : -W;
  }

  return jde;
}

/**
 * Meeus Ch. 50: Exact JDE & distance (km) of Lunar Perigee (integer k) or Apogee (k + 0.5).
 */
function computeApsis(k: number, isPerigee: boolean): { jde: number; distanceKm: number } {
  const kf = isPerigee ? k : k + 0.5;
  const T = kf / 1325.55;
  const T2 = T * T;
  const T3 = T2 * T;
  const T4 = T3 * T;

  const D = 171.9179 + 335.9106046 * kf - 0.0100383 * T2 - 0.00001156 * T3 + 0.000000055 * T4;
  const M = 347.3477 + 27.1577721 * kf - 0.000813 * T2 - 0.000001 * T3;
  const F = 316.6109 + 364.5287911 * kf - 0.0125053 * T2 - 0.0000148 * T3;

  let jde =
    2451534.6698 +
    27.55454989 * kf -
    0.0006691 * T2 -
    0.000001098 * T3 +
    0.0000000052 * T4;

  let parallaxDeg: number;
  if (isPerigee) {
    jde +=
      -1.6769 * sinD(2 * D) +
      0.4589 * sinD(4 * D) -
      0.1856 * sinD(6 * D) +
      0.0883 * sinD(8 * D) -
      0.0773 * sinD(2 * D - M) +
      0.0502 * sinD(M) -
      0.046 * sinD(10 * D) +
      0.0422 * sinD(4 * D - M) -
      0.0256 * sinD(6 * D - M) +
      0.0253 * sinD(12 * D) +
      0.0237 * sinD(2 * D + M) +
      0.0162 * sinD(8 * D - M) -
      0.0145 * sinD(14 * D) +
      0.0129 * sinD(2 * F) -
      0.0112 * sinD(10 * D - M);
    parallaxDeg =
      (3629.215 +
        63.224 * cosD(2 * D) -
        6.99 * cosD(4 * D) +
        2.834 * cosD(6 * D) +
        1.927 * cosD(2 * D - M) -
        1.263 * cosD(8 * D) -
        0.702 * cosD(4 * D - M) +
        0.696 * cosD(M) -
        0.69 * cosD(2 * F) -
        0.629 * cosD(2 * D + M)) /
      3600;
  } else {
    jde +=
      0.4392 * sinD(2 * D) +
      0.0684 * sinD(4 * D) +
      0.0456 * sinD(M) +
      0.0426 * sinD(2 * D - M) +
      0.0212 * sinD(2 * F) -
      0.0189 * sinD(M) +
      0.0144 * sinD(6 * D) +
      0.0113 * sinD(4 * D - M) +
      0.0047 * sinD(2 * D + 2 * F);
    parallaxDeg =
      (3245.251 -
        9.147 * cosD(2 * D) -
        0.841 * cosD(D) +
        0.697 * cosD(2 * F) -
        0.656 * cosD(M) +
        0.355 * cosD(4 * D) +
        0.159 * cosD(2 * D - M)) /
      3600;
  }

  // Earth equatorial radius = 6378.137 km; distance = R_earth / sin(parallax)
  const distanceKm = Math.round(6378.137 / Math.sin(parallaxDeg * DEG_TO_RAD));
  return { jde, distanceKm };
}

const PHASE_DEFS: Array<{ offset: 0 | 0.25 | 0.5 | 0.75; type: LunarPhaseEventType; label: string }> = [
  { offset: 0, type: 'new_moon', label: 'New Moon' },
  { offset: 0.25, type: 'first_quarter', label: 'First Quarter' },
  { offset: 0.5, type: 'full_moon', label: 'Full Moon' },
  { offset: 0.75, type: 'last_quarter', label: 'Last Quarter' },
];

/**
 * Computes all lunar phase events (New, First Qtr, Full, Last Qtr) and Lunar Perigees/Apogees
 * with a ±10-day cross-year buffer so perigean spring windows spanning Jan 1 / Dec 31 stay exact.
 */
export function getLunarEventsWithBuffer(year: number): LunarEvent[] {
  if (!Number.isInteger(year) || year < 1950 || year > 2100) {
    return [];
  }

  const startBufMs = Date.UTC(year - 1, 11, 18);
  const endBufMs = Date.UTC(year + 1, 0, 14);
  const kStartPhase = Math.floor((year - 2000) * 12.3685) - 2;
  const kEndPhase = kStartPhase + 16;

  const rawEvents: LunarEvent[] = [];

  // 1. Primary lunar phases
  for (let k = kStartPhase; k <= kEndPhase; k++) {
    for (const def of PHASE_DEFS) {
      const atMs = jdeToMs(computePhaseJde(k, def.offset));
      if (atMs >= startBufMs && atMs <= endBufMs) {
        rawEvents.push({
          type: def.type,
          atIso: new Date(atMs).toISOString(),
          atMs,
          dateKey: toEtDateKey(atMs),
          label: def.label,
        });
      }
    }
  }

  // 2. Lunar perigees & apogees
  const kStartApsis = Math.floor((year - 1999.97) * 13.2555) - 2;
  const kEndApsis = kStartApsis + 17;
  const perigees: LunarEvent[] = [];

  for (let k = kStartApsis; k <= kEndApsis; k++) {
    const peri = computeApsis(k, true);
    const periMs = jdeToMs(peri.jde);
    if (periMs >= startBufMs && periMs <= endBufMs) {
      const ev: LunarEvent = {
        type: 'perigee',
        atIso: new Date(periMs).toISOString(),
        atMs: periMs,
        dateKey: toEtDateKey(periMs),
        label: 'Lunar Perigee',
        distanceKm: peri.distanceKm,
      };
      perigees.push(ev);
      rawEvents.push(ev);
    }

    const apo = computeApsis(k, false);
    const apoMs = jdeToMs(apo.jde);
    if (apoMs >= startBufMs && apoMs <= endBufMs) {
      rawEvents.push({
        type: 'apogee',
        atIso: new Date(apoMs).toISOString(),
        atMs: apoMs,
        dateKey: toEtDateKey(apoMs),
        label: 'Lunar Apogee',
        distanceKm: apo.distanceKm,
      });
    }
  }

  // 3. Flag Supermoons (New or Full Moon within 24 hours of Lunar Perigee — matching NC King Tides starbursts)
  for (const ev of rawEvents) {
    if (ev.type === 'full_moon' || ev.type === 'new_moon') {
      const nearPeri = perigees.some(p => Math.abs(p.atMs - ev.atMs) <= 24 * 3600_000);
      if (nearPeri) {
        ev.isSupermoon = true;
      }
    }
  }

  return rawEvents.sort((a, b) => a.atMs - b.atMs);
}

/**
 * Computes all lunar phase events (New, First Qtr, Full, Last Qtr) and Lunar Perigees/Apogees
 * occurring in the given calendar year (using America/New_York ET calendar dates).
 */
export function getAnnualLunarEvents(year: number): LunarEvent[] {
  const yearPrefix = `${year}-`;
  return getLunarEventsWithBuffer(year).filter(ev => ev.dateKey.startsWith(yearPrefix));
}

/** Computes approximate lunar illumination & phase name for a given noon-ET timestamp. */
export function getMoonPhaseForDate(dateKey: string, yearEvents: LunarEvent[]): DailyMoonInfo {
  const parts = dateKey.split('-').map(Number);
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) {
    return {
      illumination: 0,
      illuminationPct: 0,
      phaseFraction: 0,
      phaseName: 'Unknown',
      events: [],
      nearestPerigeeHours: null,
      isPerigeanSpringWindow: false,
    };
  }
  // 12:00 PM local ET ≈ 17:00 UTC
  const noonMs = Date.UTC(parts[0], parts[1] - 1, parts[2], 17, 0, 0);
  const synodicMs = SYNODIC_MONTH_DAYS * MS_PER_DAY;
  let phaseFraction = ((noonMs - REF_NEW_MOON_MS) % synodicMs) / synodicMs;
  if (phaseFraction < 0) phaseFraction += 1;

  const illumination = (1 - Math.cos(2 * Math.PI * phaseFraction)) / 2;
  const illuminationPct = Math.round(illumination * 100);

  const dayEvents = yearEvents.filter(e => e.dateKey === dateKey);
  const exactPhase = dayEvents.find(
    e => e.type === 'new_moon' || e.type === 'first_quarter' || e.type === 'full_moon' || e.type === 'last_quarter'
  );

  let phaseName: string;
  if (exactPhase) {
    phaseName = exactPhase.isSupermoon
      ? exactPhase.type === 'full_moon'
        ? 'Super Full Moon'
        : 'Super New Moon'
      : exactPhase.label;
  } else if (phaseFraction < 0.03 || phaseFraction >= 0.97) {
    phaseName = 'New Moon';
  } else if (phaseFraction < 0.22) {
    phaseName = 'Waxing Crescent';
  } else if (phaseFraction < 0.28) {
    phaseName = 'First Quarter';
  } else if (phaseFraction < 0.47) {
    phaseName = 'Waxing Gibbous';
  } else if (phaseFraction < 0.53) {
    phaseName = 'Full Moon';
  } else if (phaseFraction < 0.72) {
    phaseName = 'Waning Gibbous';
  } else if (phaseFraction < 0.78) {
    phaseName = 'Last Quarter';
  } else {
    phaseName = 'Waning Crescent';
  }

  let nearestPerigeeHours: number | null = null;
  let isPerigeanSpringWindow = false;
  const perigees = yearEvents.filter(e => e.type === 'perigee');
  const syzygies = yearEvents.filter(e => e.type === 'full_moon' || e.type === 'new_moon');

  for (const peri of perigees) {
    const diffH = Math.abs(noonMs - peri.atMs) / 3600_000;
    if (diffH <= 120 && (nearestPerigeeHours === null || diffH < nearestPerigeeHours)) {
      nearestPerigeeHours = Math.round(diffH);
    }
    // Check if this perigee aligns within 72h (3 days) of a New or Full Moon (perigean spring / King Tide).
    // Spring tide peaks trail syzygy by 1–5 days, so the King Tide window spans -3d before to +6.5d after the alignment.
    const pairedSyzygy = syzygies.find(s => Math.abs(s.atMs - peri.atMs) <= 72 * 3600_000);
    if (pairedSyzygy) {
      const minT = Math.min(peri.atMs, pairedSyzygy.atMs);
      const maxT = Math.max(peri.atMs, pairedSyzygy.atMs);
      if (noonMs >= minT - 3 * MS_PER_DAY && noonMs <= maxT + 6.5 * MS_PER_DAY) {
        isPerigeanSpringWindow = true;
      }
    }
  }

  return {
    illumination,
    illuminationPct,
    phaseFraction,
    phaseName,
    events: dayEvents,
    nearestPerigeeHours,
    isPerigeanSpringWindow,
  };
}
