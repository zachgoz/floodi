import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCATIONS } from 'src/constants/locations';
import type { ChallengerOutlookDocument } from 'src/components/dashboard/useChallengerOutlook';
import {
  getAnnualLunarEvents,
  getMoonPhaseForDate,
  toEtDateKey,
} from 'src/utils/lunarEphemeris';
import {
  buildAnnualCalendarModel,
  buildKingTideIcs,
  clearAnnualHiLoCache,
  fetchAnnualNoaaHiLo,
  getStationPhaseShiftMinutes,
  parseNoaaHiLoPredictions,
} from 'src/utils/kingTideCalendar';

describe('lunarEphemeris', () => {
  it('handles degenerate and out-of-range inputs safely', () => {
    expect(getAnnualLunarEvents(NaN)).toEqual([]);
    expect(getAnnualLunarEvents(1800)).toEqual([]);
    expect(getAnnualLunarEvents(2200)).toEqual([]);
    expect(toEtDateKey('not-a-date')).toBe('');

    const badMoon = getMoonPhaseForDate('invalid-key', []);
    expect(badMoon.phaseName).toBe('Unknown');
    expect(badMoon.illuminationPct).toBe(0);
    expect(badMoon.events).toEqual([]);
  });

  it('computes accurate 2026 Full Moons, New Moons, and Perigees (matching Thanksgiving & Christmas King Tides)', () => {
    const events2026 = getAnnualLunarEvents(2026);
    const fullMoons = events2026.filter(e => e.type === 'full_moon');
    const newMoons = events2026.filter(e => e.type === 'new_moon');
    const perigees = events2026.filter(e => e.type === 'perigee');

    // 2026 has 13 full moons (including a May Blue Moon) and 12 new moons
    expect(fullMoons.length).toBe(13);
    expect(newMoons.length).toBe(12);
    expect(perigees.length).toBeGreaterThanOrEqual(13);

    // Strictly sorted chronologically
    for (let i = 1; i < events2026.length; i++) {
      expect(events2026[i].atMs).toBeGreaterThanOrEqual(events2026[i - 1].atMs);
    }

    // Verify Thanksgiving Full Moon (Nov 24, 2026) and Christmas Super Full Moon + Perigee (Dec 23-24, 2026)
    const novFull = fullMoons.find(e => e.dateKey === '2026-11-24');
    expect(novFull).toBeDefined();

    const decFull = fullMoons.find(e => e.dateKey === '2026-12-23' || e.dateKey === '2026-12-24');
    expect(decFull).toBeDefined();
    expect(decFull?.isSupermoon).toBe(true);

    const decPerigee = perigees.find(e => e.dateKey === '2026-12-23' || e.dateKey === '2026-12-24');
    expect(decPerigee).toBeDefined();
    expect(decPerigee!.distanceKm!).toBeGreaterThan(355_000);
    expect(decPerigee!.distanceKm!).toBeLessThan(365_000);

    // Christmas Eve sits squarely inside the Perigean Spring Tide window
    const dec24Moon = getMoonPhaseForDate('2026-12-24', events2026);
    expect(dec24Moon.isPerigeanSpringWindow).toBe(true);
    expect(dec24Moon.illuminationPct).toBeGreaterThanOrEqual(96);
  });
});

describe('kingTideCalendar', () => {
  const cb = LOCATIONS['carolina-beach'];

  beforeEach(() => {
    clearAnnualHiLoCache();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects malformed/sentinel NOAA hilo rows and applies exact station phase shift', () => {
    expect(parseNoaaHiLoPredictions(null, 60)).toEqual([]);
    expect(parseNoaaHiLoPredictions([], 60)).toEqual([]);
    expect(getStationPhaseShiftMinutes('carolina-beach')).toBe(60);
    expect(getStationPhaseShiftMinutes('beaufort')).toBe(0);

    const parsed = parseNoaaHiLoPredictions(
      [
        { t: '2026-12-24 11:58', v: '5.250', type: 'H' },
        { t: '2026-12-24 18:10', v: '-0.300', type: 'L' },
        { t: '2026-12-24 20:00', v: '99.90', type: 'H' }, // sentinel rejected
        { t: 'bad-time', v: '4.0', type: 'H' },
        { t: '2026-12-24 23:00', v: '4.1', type: 'X' }, // invalid type rejected
      ],
      60
    );

    expect(parsed).toHaveLength(2);
    // 11:58 UTC + 60m = 12:58 UTC = 7:58 AM EST on Dec 24
    expect(parsed[0].tIso).toBe('2026-12-24T12:58:00.000Z');
    expect(parsed[0].dateKey).toBe('2026-12-24');
    expect(parsed[0].heightFt).toBe(5.25);
    expect(parsed[0].type).toBe('H');
    expect(parsed[1].type).toBe('L');
    expect(parsed[1].heightFt).toBe(-0.3);
  });

  it('builds a lossless 365-day model with 3-tier FloodCast impact overlay, exact flood windows, and King Tide grouping', () => {
    // Generate realistic annual Hi/Lo highs: baseline 4.2 ft, spiking to 5.25 ft on Dec 23-26 (Christmas King Tide)
    const rawPreds: Array<{ t: string; v: string; type: string }> = [];
    for (let m = 0; m < 12; m++) {
      const dim = new Date(Date.UTC(2026, m + 1, 0)).getUTCDate();
      for (let d = 1; d <= dim; d++) {
        const mm = String(m + 1).padStart(2, '0');
        const dd = String(d).padStart(2, '0');
        let hVal = 4.2;
        if (m === 11 && d >= 23 && d <= 26) hVal = d === 24 ? 5.25 : 5.15;
        if (m === 9 && d >= 26 && d <= 28) hVal = 5.58; // Oct King Tide (past)
        rawPreds.push({ t: `2026-${mm}-${dd} 12:00`, v: hVal.toFixed(3), type: 'H' });
      }
    }
    const hiLo = parseNoaaHiLoPredictions(rawPreds, 60);

    // Live 21-day challenger issued Dec 13, 2026 with:
    //  - Operational (Day +1, Dec 14): 5.15 ft total, 5.95 ft upper -> Watch (tier='operational')
    //  - Extended Outlook (Day +12, Dec 25): 5.75 ft peak, above 5.6 ft from 13:00Z to 15:00Z (2h window) -> Minor (tier='outlook')
    const challenger: ChallengerOutlookDocument = {
      challengerId: 'timesfm-3',
      locationId: 'carolina-beach',
      generatedAt: '2026-12-13T12:00:00.000Z',
      expiresAt: '2026-12-13T13:00:00.000Z',
      status: 'available',
      engine: 'bigquery-ai-forecast',
      horizonSteps: 1008,
      thresholdFt: 5.6,
      peak: null,
      covariatesUsed: [],
      points: [
        // Dec 14 operational (Day +1)
        { t: '2026-12-14T16:00:00.000Z', totalFt: 4.9, tideFt: 3.7, residualFt: 1.2, lowerFt: 4.1, upperFt: 5.5 },
        { t: '2026-12-14T16:30:00.000Z', totalFt: 5.15, tideFt: 3.9, residualFt: 1.25, lowerFt: 4.35, upperFt: 5.95, drivers: { oceanSurgeFt: 1.15, windSetupFt: 0.05, riverFlowFt: 0.05, rainfallRunoffFt: 0, estuarineHarmonicFt: 0 } },
        // Dec 25 extended outlook (Day +12) crossing 5.6 ft from 13:00Z to 15:00Z (8:00 AM - 10:00 AM ET)
        { t: '2026-12-25T12:30:00.000Z', totalFt: 5.45, tideFt: 4.9, residualFt: 0.55, lowerFt: 4.3, upperFt: 6.6 },
        { t: '2026-12-25T13:00:00.000Z', totalFt: 5.62, tideFt: 5.05, residualFt: 0.57, lowerFt: 4.4, upperFt: 6.84 },
        { t: '2026-12-25T14:00:00.000Z', totalFt: 5.75, tideFt: 5.18, residualFt: 0.57, lowerFt: 4.5, upperFt: 6.99 },
        { t: '2026-12-25T15:00:00.000Z', totalFt: 5.61, tideFt: 5.04, residualFt: 0.57, lowerFt: 4.4, upperFt: 6.82 },
        { t: '2026-12-25T15:30:00.000Z', totalFt: 5.35, tideFt: 4.8, residualFt: 0.55, lowerFt: 4.2, upperFt: 6.5 },
      ],
    };

    const now = new Date('2026-12-13T12:00:00.000Z');
    const model = buildAnnualCalendarModel({ year: 2026, location: cb, hiLoEvents: hiLo, challenger, now });

    // Lossless 365-day partition (no missing or duplicate calendar days)
    expect(model.orderedDays).toHaveLength(365);
    expect(Object.keys(model.daysByKey)).toHaveLength(365);

    // Day +1 Operational Watch
    const dec14 = model.daysByKey['2026-12-14'];
    expect(dec14.forecast?.tier).toBe('operational');
    expect(dec14.forecast?.severity).toBe('watch');
    expect(dec14.forecast?.predictedPeakFt).toBe(5.15);
    expect(dec14.forecast?.primaryDriverLabel).toBe('Ocean Surge (+1.2 ft)');
    expect(dec14.badgeLevel).toBe('watch');

    // Day +12 Christmas Extended Outlook Minor Flood + exact 2h flood window
    const dec25 = model.daysByKey['2026-12-25'];
    expect(dec25.isKingTide).toBe(true);
    expect(dec25.forecast?.tier).toBe('outlook');
    expect(dec25.forecast?.severity).toBe('minor');
    expect(dec25.forecast?.predictedPeakFt).toBe(5.75);
    expect(dec25.forecast?.floodStartIso).toBe('2026-12-25T13:00:00.000Z');
    expect(dec25.forecast?.floodEndIso).toBe('2026-12-25T15:00:00.000Z');
    expect(dec25.forecast?.floodDurationMinutes).toBe(120);
    expect(dec25.badgeLevel).toBe('minor');

    // Next King Tide Window identifies Dec 23-26 (skipping past Oct 26-28 window)
    expect(model.nextKingTideWindow).not.toBeNull();
    expect(model.nextKingTideWindow?.startDateKey).toBe('2026-12-23');
    expect(model.nextKingTideWindow?.endDateKey).toBe('2026-12-26');
    expect(model.nextKingTideWindow?.highestSeverity).toBe('minor');
    expect(model.nextKingTideWindow?.peakForecastFt).toBe(5.75);
    expect(model.nextKingTideWindow?.lunarAlignmentLabel).toContain('Full Moon + Perigee');

    // Cross-location guard: Beaufort must NOT inherit Carolina Beach's challenger overlay
    const beaufortModel = buildAnnualCalendarModel({
      year: 2026,
      location: LOCATIONS['beaufort'],
      hiLoEvents: [],
      challenger,
      now,
    });
    expect(beaufortModel.daysByKey['2026-12-25'].forecast).toBeNull();

    // RFC 5545 .ics export includes exact flood window UTC bounds and location
    const ics = buildKingTideIcs(dec25, 'Carolina Beach, NC');
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('DTSTART:20261225T130000Z');
    expect(ics).toContain('DTEND:20261225T150000Z');
    expect(ics).toContain('Carolina Beach, NC');
    expect(ics).toContain('END:VCALENDAR');
  });

  it('recovers cleanly from corrupted localStorage cache and caches valid NOAA annual predictions', async () => {
    window.localStorage.setItem('floodi.annualHiLo.v1.8658163_2026_60', '{corrupted-json');

    const mockPredictions = Array.from({ length: 365 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 0, 1 + i, 12, 0));
      const pad = (n: number) => String(n).padStart(2, '0');
      return {
        t: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} 12:00`,
        v: '4.500',
        type: 'H',
      };
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ predictions: mockPredictions }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const first = await fetchAnnualNoaaHiLo('8658163', 2026, 60);
    expect(first).toHaveLength(365);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Second call hits cache with zero extra network requests
    const second = await fetchAnnualNoaaHiLo('8658163', 2026, 60);
    expect(second).toHaveLength(365);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
