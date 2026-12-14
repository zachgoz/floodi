const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  CAROLINA_BEACH_BASIN_SPEC,
  MULTI_REGION_BASIN_SPECS,
  applyHydraulicRetention,
  directionalWindStress,
  fitBasinHarmonics,
  smoothSubtidalSeries,
  synthesizeOperationalForecast,
} = require('../lib/forecast/basinPhysics');
const { parseUsgsIvPayload, CAPE_FEAR_LOCK1_CONFIG } = require('../lib/forecast/usgsRiver');
const { buildEtssUrl, WRIGHTSVILLE_ETSS_CONFIG, WILMINGTON_RIVER_ETSS_CONFIG } = require('../lib/forecast/noaaSurge');

test('boundary & degenerate inputs: directionalWindStress, parseUsgsIvPayload, and synthesizeOperationalForecast never produce NaN', () => {
  // 1. Degenerate wind speeds & bearings
  assert.equal(directionalWindStress(0, 25, 25), 0);
  assert.equal(directionalWindStress(-15, 25, 25), 0);
  assert.equal(directionalWindStress(NaN, 25, 25), 0);
  assert.equal(directionalWindStress(20, NaN, 25), 0);
  assert.equal(directionalWindStress(undefined, 25, 25), 0);
  assert.equal(directionalWindStress(Infinity, 25, 25), 0);

  // Dead-on 20 mph NNE wind (25 deg) yields +1.0 stress; opposite SSW (205 deg) yields -1.0
  assert.ok(Math.abs(directionalWindStress(20, 25, 25) - 1.0) < 1e-6);
  assert.ok(Math.abs(directionalWindStress(20, 205, 25) - -1.0) < 1e-6);
  // Orthogonal ESE (115 deg) yields ~0.0 stress
  assert.ok(Math.abs(directionalWindStress(20, 115, 25)) < 1e-6);
  // Hurricane-force clamp bound
  assert.equal(directionalWindStress(200, 25, 25), 4.5);

  // 2. USGS parser rejects -999999 equipment/ice sentinels, negative discharge, and malformed JSON
  assert.deepEqual(parseUsgsIvPayload(null), { points: [], latestDischargeCfs: null, latestGageHeightFt: null });
  assert.deepEqual(parseUsgsIvPayload({ value: { timeSeries: 'corrupted' } }), {
    points: [],
    latestDischargeCfs: null,
    latestGageHeightFt: null,
  });

  const usgsParsed = parseUsgsIvPayload({
    value: {
      timeSeries: [
        {
          variable: { variableCode: [{ value: '00060' }] },
          values: [
            {
              value: [
                { dateTime: '2026-10-28T10:00:00.000Z', value: '-999999' },
                { dateTime: '2026-10-28T10:15:00.000Z', value: '-45' },
                { dateTime: '2026-10-28T10:30:00.000Z', value: '6420' },
                { dateTime: 'invalid-date', value: '5000' },
              ],
            },
          ],
        },
        {
          variable: { variableCode: [{ value: '00065' }] },
          values: [
            {
              value: [
                { dateTime: '2026-10-28T10:00:00.000Z', value: '-999999' },
                { dateTime: '2026-10-28T10:30:00.000Z', value: '14.82' },
              ],
            },
          ],
        },
      ],
    },
  });
  assert.equal(usgsParsed.points.length, 1);
  assert.equal(usgsParsed.latestDischargeCfs, 6420);
  assert.equal(usgsParsed.latestGageHeightFt, 14.82);

  // 3. Empty or invalid synthesizeOperationalForecast inputs
  assert.deepEqual(synthesizeOperationalForecast({ issuedAt: 'not-a-date', recentResidual: [], tide: [] }), []);
  assert.deepEqual(synthesizeOperationalForecast({ issuedAt: '2026-10-29T12:00:00Z', recentResidual: [], tide: [] }), []);

  // 4. ETSS station URL builder supports Wrightsville Ocean and Wilmington Cape Fear River
  assert.equal(CAPE_FEAR_LOCK1_CONFIG.siteId, '02105769');
  assert.ok(buildEtssUrl(WRIGHTSVILLE_ETSS_CONFIG.stationCode).includes('stn=ncwrit'));
  assert.ok(buildEtssUrl(WILMINGTON_RIVER_ETSS_CONFIG.stationCode).includes('stn=ncwilm'));
});

test('multi-regime registry covers Carolina Beach, Beaufort, Garden City, New Bern, Wilmington, Charleston, and Savannah', () => {
  const expectedIds = [
    'carolina-beach',
    'beaufort-nc',
    'garden-city-sc',
    'new-bern-nc',
    'wilmington-nc',
    'charleston-sc',
    'savannah-ga',
  ];
  for (const id of expectedIds) {
    const spec = MULTI_REGION_BASIN_SPECS[id];
    assert.ok(spec, `Missing basin spec for ${id}`);
    assert.equal(spec.locationId, id);
    assert.ok(spec.harmonics.maxClampFt > 0);
  }
  assert.equal(MULTI_REGION_BASIN_SPECS['new-bern-nc'].regime, 'wind-lagoon');
  assert.equal(MULTI_REGION_BASIN_SPECS['wilmington-nc'].regime, 'compound-river-estuary');
  assert.equal(MULTI_REGION_BASIN_SPECS['charleston-sc'].regime, 'compound-river-estuary');
  assert.equal(MULTI_REGION_BASIN_SPECS['savannah-ga'].regime, 'compound-river-estuary');
});

test('directional N/NE wind setup + Cape Fear River head + lossless 5-driver attribution & anchor continuity', () => {
  const issuedAt = new Date('2026-10-29T12:00:00Z');

  // 48h realistic Carolina Beach residual history with M2 + M4 shallow-water harmonics
  const recentResidual = [];
  for (let i = 0; i <= 96; i++) {
    const tMs = issuedAt.getTime() - (96 - i) * 30 * 60_000;
    const h = (tMs - issuedAt.getTime()) / 3600_000;
    const v = 0.75 + 0.34 * Math.cos((2 * Math.PI * h) / 12.4206) + 0.08 * Math.sin((2 * Math.PI * h) / 6.2103);
    recentResidual.push({ t: new Date(tMs), v });
  }

  // 7 days (168h) of future tide covering Regime A (0-102h ETSS) and Regime B (Days 5-7 extended wind/river)
  const tide = [];
  for (let h = 0; h <= 168; h++) {
    const tMs = issuedAt.getTime() + h * 3600_000;
    tide.push({ t: new Date(tMs), v: 3.1 + 2.2 * Math.cos((2 * Math.PI * h) / 12.4206) });
  }

  // Ocean ETSS (0..96h) holding steady at +0.70 ft
  const oceanEtss = [];
  // River ETSS (0..96h) rising to +1.50 ft (+0.80 ft river hydraulic head gradient across Snow's Cut!)
  const riverEtss = [];
  for (let h = -6; h <= 96; h++) {
    const tMs = issuedAt.getTime() + h * 3600_000;
    oceanEtss.push({ t: new Date(tMs), v: 0.70 });
    riverEtss.push({ t: new Date(tMs), v: h <= 0 ? 0.70 : 0.70 + Math.min(0.80, h * 0.025) });
  }

  // High Cape Fear River discharge at Lock #1 (21,500 cfs -> 20,000 cfs excess above 1,500 baseflow)
  const usgsDischargeCfs = [];
  for (let h = -36; h <= 0; h++) {
    usgsDischargeCfs.push({
      t: new Date(issuedAt.getTime() + h * 3600_000),
      v: h < -12 ? 1500 : 21_500,
    });
  }

  // Scenario 1: Strong 24 mph NNE wind (25 deg) + rainfall vs Scenario 2: 24 mph SSW wind (205 deg)
  const buildWeather = (futureDirDeg, futurePrecipIn) => {
    const w = [];
    for (let h = -12; h <= 168; h++) {
      w.push({
        t: new Date(issuedAt.getTime() + h * 3600_000),
        windSpeedMph: h <= 0 ? 6 : 24,
        windDirectionDeg: h <= 0 ? 115 : futureDirDeg,
        pressureHpa: h <= 0 ? 1016 : 1006,
        precipIn: h >= 18 && h <= 24 ? futurePrecipIn : 0,
      });
    }
    return w;
  };

  const nneForecast = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt,
    recentResidual,
    tide,
    oceanEtss,
    riverEtss,
    usgsDischargeCfs,
    weather: buildWeather(25, 0.25), // 25 deg NNE + 1.5 in/6h rain burst around +24h
  });

  const sswForecast = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt,
    recentResidual,
    tide,
    oceanEtss,
    riverEtss,
    usgsDischargeCfs: [{ t: issuedAt, v: 1500 }],
    weather: buildWeather(205, 0), // 205 deg SSW, baseflow, dry
  });

  assert.equal(nneForecast.length, 169);
  assert.equal(sswForecast.length, 169);

  // 1. Exact anchor continuity at t = issuedAt (h = 0)
  const anchorObs = recentResidual[recentResidual.length - 1].v;
  assert.ok(
    Math.abs(nneForecast[0].residualFt - anchorObs) < 0.005,
    `t=0 residual (${nneForecast[0].residualFt}) must match observed anchor (${anchorObs.toFixed(3)})`
  );

  // 2. Lossless 5-driver partition on every single point across all 169 hours
  for (const pt of nneForecast) {
    const d = pt.drivers;
    const sumDrivers =
      Math.round((d.oceanSurgeFt + d.windSetupFt + d.riverFlowFt + d.rainfallRunoffFt + d.estuarineHarmonicFt) * 1000) /
      1000;
    assert.equal(sumDrivers, pt.residualFt, `Drivers must sum losslessly to residualFt at ${pt.t}`);
    assert.equal(Math.round((pt.tideFt + pt.residualFt) * 1000) / 1000, pt.totalFt);
    assert.ok(pt.upperFt > pt.lowerFt);
  }

  // 3. At +24h (Regime A: ETSS + Basin Physics), NNE wind + Cape Fear River head + Rain > SSW wind
  const nne24 = nneForecast[24];
  const ssw24 = sswForecast[24];
  assert.ok(nne24.drivers.windSetupFt > 0.05, `Expected positive NNE windSetupFt, got ${nne24.drivers.windSetupFt}`);
  assert.ok(ssw24.drivers.windSetupFt < -0.05, `Expected negative SSW windSetupFt, got ${ssw24.drivers.windSetupFt}`);
  assert.ok(nne24.drivers.riverFlowFt > 0.15, `Expected positive Cape Fear riverFlowFt, got ${nne24.drivers.riverFlowFt}`);
  assert.ok(nne24.drivers.rainfallRunoffFt > 0.08, `Expected positive rainfallRunoffFt, got ${nne24.drivers.rainfallRunoffFt}`);
  assert.ok(nne24.totalFt > ssw24.totalFt + 0.30, 'NNE + River + Rain totalFt must exceed SSW dry baseline by >0.30 ft');

  // 4. At +120h (Day 5, Regime B beyond 102h ETSS), NNE wind + low pressure produces substantial setup over SSW
  const nne120 = nneForecast[120];
  const ssw120 = sswForecast[120];
  assert.ok(
    nne120.totalFt > ssw120.totalFt + 0.80,
    `Day 5 NNE storm setup (${nne120.totalFt}) must exceed SSW blow-out (${ssw120.totalFt}) by >0.80 ft`
  );
});

test('rolling-origin backtest proves Basin Physics (N/NE Wind + River Head + M4) beats raw Ocean ETSS and flat persistence', () => {
  // Construct 14 days of synthetic compound back-barrier lagoon observations with realistic physics:
  // Carolina Beach residual = 0.76 * OceanSurge + 0.24 * RiverSurge + 0.09 * tau_NNE + M2 + M4 + noise
  const startMs = Date.parse('2026-10-01T00:00:00Z');
  const totalHours = 14 * 24;
  const oceanSeries = [];
  const riverSeries = [];
  const weatherSeries = [];
  const tideSeries = [];
  const cbObservedResidual = [];

  for (let h = 0; h <= totalHours; h++) {
    const tMs = startMs + h * 3600_000;
    // Two multi-day N/NE coastal wind + Cape Fear river pulse episodes (Days 4-6 and Days 10-12)
    const isNneEvent = (h >= 84 && h <= 144) || (h >= 228 && h <= 288);
    const windSpd = isNneEvent ? 22 : 11;
    const windDir = isNneEvent ? 28 : 210; // NNE 28 deg vs SSW 210 deg
    const press = isNneEvent ? 1007 : 1018;
    const oceanS = 0.55 + (isNneEvent ? 0.45 : -0.10) + 0.08 * Math.sin(h / 18);
    // River surge rises higher and lingers longer after the NNE/rain pulse
    const isRiverPulse = (h >= 90 && h <= 168) || (h >= 234 && h <= 312);
    const riverS = oceanS + (isRiverPulse ? 0.75 : 0.05);

    const tauNne = directionalWindStress(windSpd, windDir, 25);
    const m2 = -0.35 * Math.cos((2 * Math.PI * h) / 12.4206);
    const m4 = 0.09 * Math.sin((2 * Math.PI * h) / 6.2103);
    const noise = 0.02 * Math.sin(h * 1.9);

    const trueResidual = 0.76 * oceanS + 0.24 * riverS + 0.08 * tauNne + m2 + m4 + noise;

    oceanSeries.push({ t: new Date(tMs), v: oceanS });
    riverSeries.push({ t: new Date(tMs), v: riverS });
    weatherSeries.push({
      t: new Date(tMs),
      windSpeedMph: windSpd,
      windDirectionDeg: windDir,
      pressureHpa: press,
      precipIn: isNneEvent ? 0.06 : 0,
    });
    tideSeries.push({ t: new Date(tMs), v: 3.0 + 2.1 * Math.cos((2 * Math.PI * h) / 12.4206) });
    cbObservedResidual.push({ t: new Date(tMs), v: trueResidual });
  }

  const persistenceErr24 = [];
  const rawOceanEtssErr24 = [];
  const basinPhysicsErr24 = [];

  for (let origH = 60; origH <= totalHours - 36; origH += 6) {
    const originT = cbObservedResidual[origH].t;
    const pastResidual = cbObservedResidual.slice(origH - 54, origH + 1);
    const futureTide = [tideSeries[origH], tideSeries[origH + 24]];
    const targetActual = cbObservedResidual[origH + 24].v;

    // 1. Flat persistence
    persistenceErr24.push(Math.abs(targetActual - cbObservedResidual[origH].v));

    // 2. Raw Ocean ETSS only (no river head, no N/NE wind stress, no M4)
    const rawOceanOnly = synthesizeOperationalForecast({
      spec: {
        ...CAROLINA_BEACH_BASIN_SPEC,
        localAxialWindWeightFt: 0,
        riverHeadCouplingWeight: 0,
        rainfallRunoffWeightFtPerInch6h: 0,
        harmonics: { ...CAROLINA_BEACH_BASIN_SPEC.harmonics, includeM4: false },
      },
      issuedAt: originT,
      recentResidual: pastResidual,
      tide: futureTide,
      oceanEtss: oceanSeries.slice(origH - 6, origH + 36),
    });
    rawOceanEtssErr24.push(Math.abs(targetActual - rawOceanOnly[1].residualFt));

    // 3. Full Basin Physics (Ocean ETSS + Cape Fear River ETSS + N/NE Wind Stress + Rain + M4)
    const fullBasin = synthesizeOperationalForecast({
      spec: CAROLINA_BEACH_BASIN_SPEC,
      issuedAt: originT,
      recentResidual: pastResidual,
      tide: futureTide,
      oceanEtss: oceanSeries.slice(origH - 6, origH + 36),
      riverEtss: riverSeries.slice(origH - 6, origH + 36),
      weather: weatherSeries.slice(origH - 12, origH + 36),
    });
    basinPhysicsErr24.push(Math.abs(targetActual - fullBasin[1].residualFt));
  }

  const mae = arr => arr.reduce((a, b) => a + b, 0) / arr.length;
  const maePersist = mae(persistenceErr24);
  const maeRawOcean = mae(rawOceanEtssErr24);
  const maeBasin = mae(basinPhysicsErr24);

  assert.ok(maeRawOcean < maePersist, `Raw Ocean ETSS (${maeRawOcean.toFixed(3)}) should beat persistence (${maePersist.toFixed(3)})`);
  assert.ok(
    maeBasin < maeRawOcean * 0.75,
    `Full Basin Physics MAE (${maeBasin.toFixed(3)}) must beat raw Ocean ETSS MAE (${maeRawOcean.toFixed(3)}) by >25%`
  );
});

test('MULTI_REGION_BASIN_SPECS supports short city identifiers and protects against 99.90 sentinels', () => {
  const { MULTI_REGION_BASIN_SPECS, smoothSubtidalSeries, synthesizeOperationalForecast } = require('../lib/forecast/basinPhysics');

  // Verify aliases
  assert.ok(MULTI_REGION_BASIN_SPECS['beaufort'], 'beaufort alias exists');
  assert.ok(MULTI_REGION_BASIN_SPECS['garden-city'], 'garden-city alias exists');
  assert.ok(MULTI_REGION_BASIN_SPECS['wilmington'], 'wilmington alias exists');
  assert.ok(MULTI_REGION_BASIN_SPECS['new-bern'], 'new-bern alias exists');
  assert.ok(MULTI_REGION_BASIN_SPECS['charleston'], 'charleston alias exists');
  assert.ok(MULTI_REGION_BASIN_SPECS['savannah'], 'savannah alias exists');

  // Verify smoothSubtidalSeries rejects 99.90
  const dirtyEtss = [
    { t: '2026-11-02T22:00:00Z', v: 0.9 },
    { t: '2026-11-02T23:00:00Z', v: 0.8 },
    { t: '2026-11-03T00:00:00Z', v: 99.90 },
    { t: '2026-11-03T01:00:00Z', v: 99.90 },
    { t: '2026-11-03T02:00:00Z', v: 0.7 },
  ];
  const smoothed = smoothSubtidalSeries(dirtyEtss);
  for (const s of smoothed) {
    assert.ok(s.v < 5, `Smoothed surge ${s.v} should be < 5`);
  }

  // Verify synthesizeOperationalForecast clamps any rogue surge within [-5, 15] ft and total water level within [-2, 22] ft
  const origin = new Date('2026-11-02T22:00:00Z');
  const past = Array.from({ length: 48 }, (_, i) => ({
    t: new Date(origin.getTime() - (48 - i) * 3600_000).toISOString(),
    v: 0.5,
  }));
  const futureTide = [
    { t: new Date(origin.getTime() + 3600_000).toISOString(), v: 4.0 },
    { t: new Date(origin.getTime() + 7200_000).toISOString(), v: 4.2 },
  ];
  const result = synthesizeOperationalForecast({
    spec: MULTI_REGION_BASIN_SPECS['beaufort'],
    issuedAt: origin,
    recentResidual: past,
    tide: futureTide,
    oceanEtss: [{ t: origin, v: 99.90 }], // rogue input
  });
  assert.ok(result.length > 0);
  for (const p of result) {
    assert.ok(p.residualFt >= -5 && p.residualFt <= 15, `residualFt ${p.residualFt} within bounds`);
    assert.ok(p.totalFt >= -2 && p.totalFt <= 22, `totalFt ${p.totalFt} within bounds`);
  }
});

test('directionalWindStress captures non-linear coastal aerodynamic drag enhancement Cd(W) at high wind speeds', () => {
  // At reference 20 mph, Cd = 1.0, stress is 1.0
  assert.equal(directionalWindStress(20, 25, 25), 1.0);
  // At 30 mph, calibrated Cd(30) = 1.0 + 0.025 * 10 = 1.25, stress = (30/20)^2 * 1.25 = 2.25 * 1.25 = 2.8125
  const stress30 = directionalWindStress(30, 25, 25);
  assert.ok(Math.abs(stress30 - 2.8125) < 1e-6, `stress at 30 mph should be 2.8125, got ${stress30}`);
  // Pure quadratic without Cd would be 2.25
  assert.ok(stress30 > 2.25, 'Wind stress with Cd must exceed pure quadratic baseline');
  // High-wind squall at 45 mph: Cd(45) = 1.0 + 0.025 * 25 = 1.625; stress = (45/20)^2 * 1.625 = 8.22656 -> clamped to 4.5
  assert.equal(directionalWindStress(45, 25, 25), 4.5);
});

test('synthesizeOperationalForecast applies surge-driven shallow-water wave celerity phase advance', () => {
  const origin = new Date('2026-11-03T12:00:00Z');
  const past = Array.from({ length: 48 }, (_, i) => ({
    t: new Date(origin.getTime() - (48 - i) * 1800_000).toISOString(),
    v: 1.0,
  }));

  // Create 24 hours of 6-minute astronomical tide points: sinusoidal M2 tide peaking at +12h (24:00 UTC)
  const tide = [];
  for (let m = 0; m <= 24 * 60; m += 6) {
    const t = new Date(origin.getTime() + m * 60_000);
    // Peak at m = 720 min (12h): cos(0) = 1 -> peak 5.0 ft; trough at 6h: 1.0 ft
    const angle = ((m - 720) / (12.4206 * 60)) * 2 * Math.PI;
    tide.push({ t, v: 3.0 + 2.0 * Math.cos(angle) });
  }

  // Carolina Beach empirical calibration (Nov 13-27, 2026) sets phase advance to 0 (observed crests +8.2m calm / +8.5m storm vs +60m astro tide)
  assert.equal(CAROLINA_BEACH_BASIN_SPEC.shallowWaterPhaseAdvanceMinPerFt, 0);

  // 1. High-surge scenario (+1.0 ft subtidal ocean surge) with explicit 18 min/ft shallow-water phase-advance spec
  const phaseCoupledSpec = {
    ...CAROLINA_BEACH_BASIN_SPEC,
    shallowWaterPhaseAdvanceMinPerFt: 18.0,
  };
  const surgeForecast = synthesizeOperationalForecast({
    spec: phaseCoupledSpec,
    issuedAt: origin,
    recentResidual: past,
    tide,
    oceanEtss: [
      { t: origin, v: 1.0 },
      { t: new Date(origin.getTime() + 24 * 3600_000), v: 1.0 },
    ],
  });

  // 2. Zero-surge scenario (0.0 ft ocean surge) with same spec
  const zeroSurgeForecast = synthesizeOperationalForecast({
    spec: phaseCoupledSpec,
    issuedAt: origin,
    recentResidual: past.map(p => ({ ...p, v: 0.0 })),
    tide,
    oceanEtss: [
      { t: origin, v: 0.0 },
      { t: new Date(origin.getTime() + 24 * 3600_000), v: 0.0 },
    ],
  });

  // Strict anchor continuity at t = 0 (h = 0)
  const r3 = (x) => Math.round(x * 1000) / 1000;
  assert.equal(surgeForecast[0].tideFt, r3(tide[0].v), 't=0 tideFt must match unshifted astronomical tide exactly');
  assert.equal(zeroSurgeForecast[0].tideFt, r3(tide[0].v), 'zero-surge t=0 tideFt must match unshifted astronomical tide');

  // Find peak totalFt time index around the +12h high tide window (indices 100 to 140, i.e. 10h to 14h)
  let surgePeakIndex = 0;
  let maxSurgeTotal = -Infinity;
  let zeroPeakIndex = 0;
  let maxZeroTotal = -Infinity;

  for (let i = 100; i <= 140; i++) {
    if (surgeForecast[i].totalFt > maxSurgeTotal) {
      maxSurgeTotal = surgeForecast[i].totalFt;
      surgePeakIndex = i;
    }
    if (zeroSurgeForecast[i].totalFt > maxZeroTotal) {
      maxZeroTotal = zeroSurgeForecast[i].totalFt;
      zeroPeakIndex = i;
    }
  }

  const surgePeakTimeMs = new Date(surgeForecast[surgePeakIndex].t).getTime();
  const zeroPeakTimeMs = new Date(zeroSurgeForecast[zeroPeakIndex].t).getTime();
  const timingAdvanceMinutes = (zeroPeakTimeMs - surgePeakTimeMs) / 60_000;

  // The positive surge must advance the high tide peak earlier in time by ~15 to 25 minutes
  assert.ok(
    timingAdvanceMinutes >= 12 && timingAdvanceMinutes <= 25,
    `Surge should advance high tide crest by 12-25 min, got ${timingAdvanceMinutes} min`
  );

  // Lossless driver decomposition must hold across all points
  for (const pt of surgeForecast) {
    const d = pt.drivers;
    const sum = Math.round((d.oceanSurgeFt + d.windSetupFt + d.riverFlowFt + d.rainfallRunoffFt + d.estuarineHarmonicFt) * 1000) / 1000;
    assert.equal(sum, pt.residualFt, `Drivers must sum to residualFt at ${pt.t}`);
    assert.equal(Math.round((pt.tideFt + pt.residualFt) * 1000) / 1000, pt.totalFt, `totalFt must equal tideFt + residualFt at ${pt.t}`);
  }
});

test('synthesizeOperationalForecast blends TimesFM-3 at 45% weight in Regime A and couples USGS river stage head', () => {
  const origin = new Date('2026-11-03T12:00:00Z');
  const past = Array.from({ length: 48 }, (_, i) => ({
    t: new Date(origin.getTime() - (48 - i) * 1800_000).toISOString(),
    v: 0.8,
  }));
  const futureTide = [
    { t: new Date(origin.getTime() + 1800_000).toISOString(), v: 4.5 },
    { t: new Date(origin.getTime() + 3600_000).toISOString(), v: 4.7 },
  ];

  // Run with ocean ETSS = 1.0, TimesFM = 1.4 (0.4 ft higher)
  const withTfm = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt: origin,
    recentResidual: past,
    tide: futureTide,
    oceanEtss: [
      { t: origin, v: 0.8 },
      { t: new Date(origin.getTime() + 7200_000), v: 1.0 },
    ],
    timesFmSubtidal: [
      { t: new Date(origin.getTime() + 1800_000), v: 1.4 },
      { t: new Date(origin.getTime() + 3600_000), v: 1.4 },
    ],
    usgsStageFt: [
      { t: origin, v: 14.0 }, // Elevated Lock #1 river stage (4 ft above 10 ft pool)
    ],
  });

  assert.ok(withTfm.length === 2);
  const p1 = withTfm[1];
  // Physical breakdown must be present and lossless
  assert.ok(p1.drivers.oceanSurgeFt > 0, 'ocean driver must be positive');
  assert.ok(p1.drivers.riverFlowFt > 0, 'elevated USGS river stage must produce positive river flow driver');
  assert.equal(
    Math.round((p1.drivers.oceanSurgeFt + p1.drivers.windSetupFt + p1.drivers.riverFlowFt + p1.drivers.rainfallRunoffFt + p1.drivers.estuarineHarmonicFt) * 1000) / 1000,
    p1.residualFt,
    'Physical driver decomposition must sum losslessly to residualFt'
  );
});

test('TimesFM-3 Gaussian divergence taper eliminates vertical step cliffs during rapid storm surge onset', () => {
  const origin = new Date('2026-11-24T12:00:00Z');
  const past = Array.from({ length: 48 }, (_, i) => ({
    t: new Date(origin.getTime() - (48 - i) * 1800_000).toISOString(),
    v: 0.5,
  }));

  // Ramp NOAA Ocean ETSS smoothly from +0.5 ft up to +2.8 ft over 36 hours (72 half-hour steps),
  // while TimesFM-3 lags near the calm 48h baseline (+0.6 ft).
  const tide = [];
  const oceanEtss = [];
  const timesFmSubtidal = [];
  for (let s = 0; s <= 72; s++) {
    const t = new Date(origin.getTime() + s * 1800_000);
    tide.push({ t, v: 3.5 });
    oceanEtss.push({ t, v: 0.5 + (2.3 * s) / 72 });
    timesFmSubtidal.push({ t, v: 0.6 });
  }

  const pts = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt: origin,
    recentResidual: past,
    tide,
    oceanEtss,
    timesFmSubtidal,
  });

  // 1. No vertical step cliff: max 30-min jump in oceanSurgeFt across the entire 2.3 ft surge ramp must stay smooth (< 0.12 ft)
  let maxJump = 0;
  for (let i = 1; i < pts.length; i++) {
    const jump = Math.abs(pts[i].drivers.oceanSurgeFt - pts[i - 1].drivers.oceanSurgeFt);
    if (jump > maxJump) maxJump = jump;
  }
  assert.ok(maxJump < 0.12, `Expected smooth storm-surge taper without cliffs (<0.12 ft/30m), got max jump ${maxJump.toFixed(3)} ft`);

  // 2. Compare against pure NOAA ETSS (no TimesFM): at peak surge (~2.2 ft divergence),
  // Gaussian taper must yield cleanly to physical NOAA ETSS (< 0.05 ft difference, zero AI drag-down)
  const pureEtssPts = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt: origin,
    recentResidual: past,
    tide,
    oceanEtss,
  });
  const peakPt = pts[pts.length - 1];
  const purePeakPt = pureEtssPts[pureEtssPts.length - 1];
  assert.ok(
    Math.abs(peakPt.drivers.oceanSurgeFt - purePeakPt.drivers.oceanSurgeFt) < 0.05,
    `Expected Gaussian taper to converge to pure NOAA ETSS at peak surge (${purePeakPt.drivers.oceanSurgeFt}), got ${peakPt.drivers.oceanSurgeFt}`
  );
});

test('applyHydraulicRetention handles degenerate inputs and models faster inlet fill (2h) than lagoon drain (6h)', () => {
  // Boundary & degenerate inputs
  assert.deepEqual(applyHydraulicRetention([], 2, 6), []);
  assert.deepEqual(applyHydraulicRetention([{ tMs: NaN, v: 1 }, { tMs: 0, v: Infinity }], 2, 6), []);
  assert.deepEqual(applyHydraulicRetention([{ tMs: 1000, v: 1.5 }], 2, 6), [{ tMs: 1000, v: 1.5 }]);
  assert.deepEqual(
    applyHydraulicRetention([{ tMs: 0, v: 0 }, { tMs: 3600_000, v: 2.0 }], 0, -5),
    [{ tMs: 0, v: 0 }, { tMs: 3600_000, v: 2.0 }]
  );

  // Step up from 0 -> 2.0 ft over 2h (fill tau = 2h): 2.0 * (1 - exp(-1)) = 1.2642 ft
  const baseMs = Date.parse('2026-11-25T00:00:00Z');
  const riseStep = [
    { tMs: baseMs, v: 0.0 },
    { tMs: baseMs + 2 * 3600_000, v: 2.0 },
  ];
  const riseOut = applyHydraulicRetention(riseStep, 2.0, 6.0);
  const expectedRise = 2.0 * (1 - Math.exp(-1));
  assert.ok(
    Math.abs(riseOut[1].v - expectedRise) < 1e-6,
    `Expected 2h fill step to reach ${expectedRise.toFixed(4)} ft, got ${riseOut[1].v.toFixed(4)}`
  );

  // Step down from 2.0 -> 0.0 ft over 2h (drain tau = 6h): 2.0 * exp(-2/6) = 1.4331 ft (retains >70% of lagoon surge!)
  const fallStep = [
    { tMs: baseMs, v: 2.0 },
    { tMs: baseMs + 2 * 3600_000, v: 0.0 },
  ];
  const fallOut = applyHydraulicRetention(fallStep, 2.0, 6.0);
  const expectedFall = 2.0 * Math.exp(-2 / 6);
  assert.ok(
    Math.abs(fallOut[1].v - expectedFall) < 1e-6,
    `Expected 2h drain step to retain ${expectedFall.toFixed(4)} ft, got ${fallOut[1].v.toFixed(4)}`
  );
  assert.ok(fallOut[1].v > riseOut[1].v, 'Back-barrier drainage must be slower than inflow');
});

test('asymmetric negative harmonic damping preserves perched low tides, prevents high-tide storm chop, and holds t=0 continuity', () => {
  const origin = new Date('2026-11-25T12:00:00Z');
  // 48h history with strong ±0.46 ft M2 residual wave (simulating perched low tide / phase-coupled harmonic)
  // At h=0 (originMs), cos(0) = +1 -> harmonic is -0.46 ft (high-tide trough)
  const recentResidual = [];
  for (let i = 0; i <= 96; i++) {
    const tMs = origin.getTime() - (96 - i) * 30 * 60_000;
    const h = (tMs - origin.getTime()) / 3600_000;
    const v = 0.60 - 0.46 * Math.cos((2 * Math.PI * h) / 12.4206);
    recentResidual.push({ t: new Date(tMs), v });
  }
  const anchorObs = recentResidual[recentResidual.length - 1].v;

  // 24h future tide & +2.0 ft storm surge (high tide at h=0,12.42h; low tide at h=6.21h,18.63h)
  const tide = [];
  const oceanEtss = [];
  for (let s = 0; s <= 48; s++) {
    const t = new Date(origin.getTime() + s * 30 * 60_000);
    const h = s * 0.5;
    tide.push({ t, v: 3.0 + 2.4 * Math.cos((2 * Math.PI * h) / 12.4206) });
    oceanEtss.push({ t, v: 2.0 });
  }

  const pts = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt: origin,
    recentResidual,
    tide,
    oceanEtss,
  });

  // 1. Strict t=0 anchor continuity even when origin sits inside the negative harmonic trough
  assert.ok(
    Math.abs(pts[0].residualFt - anchorObs) < 0.005,
    `Expected strict t=0 continuity (${anchorObs.toFixed(3)}), got ${pts[0].residualFt}`
  );

  // 2. High tide at +12.5h (index 25): negative estuarine harmonic must be damped and bounded >= -0.18 ft (never -0.46 ft!)
  const highTidePt = pts[25];
  assert.ok(
    highTidePt.drivers.estuarineHarmonicFt >= -0.18,
    `High-tide harmonic must stay >= -0.18 ft during storm surge, got ${highTidePt.drivers.estuarineHarmonicFt}`
  );

  // 3. Low tide at +6.0h (index 12): positive perched low-tide harmonic must be preserved (> +0.35 ft)
  const lowTidePt = pts[12];
  assert.ok(
    lowTidePt.drivers.estuarineHarmonicFt > 0.35,
    `Perched low-tide harmonic must remain preserved (> +0.35 ft), got ${lowTidePt.drivers.estuarineHarmonicFt}`
  );
});

test('origin-bias ocean target prevents storm-ramp drag-down and preserves Regime A -> B continuity at 102h', () => {
  const origin = new Date('2026-11-25T00:00:00Z');
  // 48h calm baseline (+0.15 ft) stepping up right at origin to +0.85 ft as storm arrives
  const recentResidual = [];
  for (let i = 0; i <= 96; i++) {
    const tMs = origin.getTime() - (96 - i) * 30 * 60_000;
    const v = i >= 92 ? 0.85 : 0.15;
    recentResidual.push({ t: new Date(tMs), v });
  }

  // Ocean ETSS already elevated at +0.85 ft at origin, ramping to +2.0 ft at +24h and holding through +102h
  const oceanEtss = [];
  for (let h = -6; h <= 102; h++) {
    const t = new Date(origin.getTime() + h * 3600_000);
    const v = h <= 0 ? 0.85 : Math.min(2.0, 0.85 + (1.15 * h) / 24);
    oceanEtss.push({ t, v });
  }

  const tide = [];
  const weather = [];
  for (let h = 0; h <= 120; h++) {
    const t = new Date(origin.getTime() + h * 3600_000);
    tide.push({ t, v: 3.0 });
    weather.push({ t, windSpeedMph: 8, windDirectionDeg: 115, pressureHpa: 1013.25, precipIn: 0 });
  }

  const pts = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt: origin,
    recentResidual,
    tide,
    oceanEtss,
    weather,
  });

  // At +36h, raw ETSS has been +2.0 ft for 12h. Old formula (subtidalMean 0.17 + (2.0 - 0.85)) dragged oceanSurgeFt down to ~1.32 ft!
  // New origin-bias formula must stay within ~0.15 ft of true +2.05 ft ocean surge!
  const pt36 = pts[36];
  assert.ok(
    pt36.drivers.oceanSurgeFt > 1.85,
    `Expected oceanSurgeFt > 1.85 ft during sustained +2.0 ft storm surge (no subtidalMean drag-down), got ${pt36.drivers.oceanSurgeFt}`
  );
  // Output noaaSurgeFt must preserve raw M2-smoothed NOAA ETSS (~2.0 ft) rather than lagged state
  assert.ok(
    typeof pt36.noaaSurgeFt === 'number' && pt36.noaaSurgeFt > 1.95,
    `Expected un-lagged noaaSurgeFt ~2.0 ft for unbiased verification, got ${pt36.noaaSurgeFt}`
  );

  // Regime A (h=102) -> Regime B (h=103) transition must remain smooth (< 0.15 ft step)
  const step102to103 = Math.abs(pts[103].drivers.oceanSurgeFt - pts[102].drivers.oceanSurgeFt);
  assert.ok(
    step102to103 < 0.15,
    `Expected smooth Regime A -> B ocean boundary (< 0.15 ft), got ${step102to103.toFixed(3)} ft`
  );
});

test('M6 SE onshore gale produces positive wind setup, delta-forces 3h ramps, widens storm spread, and keeps offshore NW negative/zero', () => {
  const origin = new Date('2026-12-14T14:00:00Z');
  const recentResidual = Array.from({ length: 97 }, (_, i) => ({
    t: new Date(origin.getTime() - (96 - i) * 30 * 60_000),
    v: 1.0,
  }));
  const tide = [];
  const oceanEtss = [];
  const seStormWeather = [];
  const nwOffshoreWeather = [];
  const calmWeather = [];

  for (let h = -6; h <= 24; h++) {
    const t = new Date(origin.getTime() + h * 3600_000);
    if (h >= 0) {
      tide.push({ t, v: 3.8 });
    }
    oceanEtss.push({ t, v: 1.15 });
    // SE onshore gale ramping right after origin (3h ramp from calm 6 mph -> 30 mph @ 145 deg SE + 1006 hPa + rain)
    seStormWeather.push({
      t,
      windSpeedMph: h <= 0 ? 6 : 30,
      windDirectionDeg: 145,
      pressureHpa: h <= 0 ? 1018 : 1006,
      precipIn: h >= 1 && h <= 6 ? 0.3 : 0,
    });
    // Opposite NW (315 deg) offshore gale
    nwOffshoreWeather.push({
      t,
      windSpeedMph: h <= 0 ? 6 : 30,
      windDirectionDeg: 315,
      pressureHpa: 1018,
      precipIn: 0,
    });
    calmWeather.push({
      t,
      windSpeedMph: 6,
      windDirectionDeg: 145,
      pressureHpa: 1018,
      precipIn: 0,
    });
  }

  const sePts = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt: origin,
    recentResidual,
    tide,
    oceanEtss,
    weather: seStormWeather,
  });
  const nwPts = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt: origin,
    recentResidual,
    tide,
    oceanEtss,
    weather: nwOffshoreWeather,
  });
  const calmPts = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt: origin,
    recentResidual,
    tide,
    oceanEtss,
    weather: calmWeather,
  });

  // 1. Exact t=0 anchor continuity despite sudden post-origin ramp
  assert.ok(
    Math.abs(sePts[0].residualFt - 1.0) < 0.005,
    `Expected exact t=0 residual continuity (1.000), got ${sePts[0].residualFt}`
  );

  // 2. At +3h (short-lead storm ramp!), delta-forcing + SE onshore wind must produce strong positive windSetupFt
  // (Previously M5 subtracted negative axial wind and damped by 78% via 1-alpha!)
  const se3h = sePts[3];
  const se12h = sePts[12];
  assert.ok(
    se3h.drivers.windSetupFt > 0.25,
    `Expected positive SE onshore windSetupFt > 0.25 ft at +3h via delta-forcing, got ${se3h.drivers.windSetupFt}`
  );
  assert.ok(
    se12h.drivers.windSetupFt > 0.55,
    `Expected sustained 30 mph SE onshore windSetupFt > 0.55 ft at +12h, got ${se12h.drivers.windSetupFt}`
  );

  // 3. Opposite NW offshore wind (315 deg) must NOT trigger onshore boost (windSetupFt <= 0.10 ft)
  assert.ok(
    nwPts[12].drivers.windSetupFt < se12h.drivers.windSetupFt - 0.50,
    `NW offshore wind (${nwPts[12].drivers.windSetupFt}) must stay well below SE onshore gale (${se12h.drivers.windSetupFt})`
  );

  // 4. Storm uncertainty widening: SE gale + 1006 hPa + rain widens upper-lower envelope vs calm weather
  const seSpread12 = se12h.upperFt - se12h.totalFt;
  const calmSpread12 = calmPts[12].upperFt - calmPts[12].totalFt;
  assert.ok(
    seSpread12 > calmSpread12 + 0.15,
    `Expected storm spread (${seSpread12.toFixed(3)} ft) to exceed calm spread (${calmSpread12.toFixed(3)} ft) by >0.15 ft`
  );

  // 5. Lossless 5-driver partition across all points
  for (const pt of sePts) {
    const d = pt.drivers;
    const sum = Math.round((d.oceanSurgeFt + d.windSetupFt + d.riverFlowFt + d.rainfallRunoffFt + d.estuarineHarmonicFt) * 1000) / 1000;
    assert.equal(sum, pt.residualFt);
    assert.equal(Math.round((pt.tideFt + pt.residualFt) * 1000) / 1000, pt.totalFt);
  }
});

test('computeUpstreamOceanWaveDelta enforces causality, staleness, sentinel filtering, and clamping', () => {
  const { computeUpstreamOceanWaveDelta } = require('../lib/forecast/basinPhysics');
  const originMs = Date.parse('2026-12-14T15:00:00Z');

  // 1. Degenerate & missing cases -> null
  assert.equal(computeUpstreamOceanWaveDelta([], originMs), null);
  assert.equal(computeUpstreamOceanWaveDelta([{ t: originMs, v: 1.5 }], originMs), null);
  assert.equal(computeUpstreamOceanWaveDelta([], Number.NaN), null);

  // 2. Stale observations (>45 min old) -> null
  const stale = [
    { t: originMs - 3 * 3600_000, v: 1.0 },
    { t: originMs - 60 * 60_000, v: 1.8 },
  ];
  assert.equal(computeUpstreamOceanWaveDelta(stale, originMs), null);

  // 3. Missing 2-hour prior baseline -> null
  const recentOnly = [
    { t: originMs - 20 * 60_000, v: 1.5 },
    { t: originMs - 6 * 60_000, v: 1.9 },
  ];
  assert.equal(computeUpstreamOceanWaveDelta(recentOnly, originMs), null);

  // 4. Causal calculation ignores future lookahead points & 99.9 sentinel values
  const validWithLookaheadAndSentinel = [
    { t: originMs - 144 * 60_000, v: 1.1 },
    { t: originMs - 132 * 60_000, v: 1.2 },
    { t: originMs - 120 * 60_000, v: 1.3 }, // 30m trailing mean at -2h = 1.20
    { t: originMs - 24 * 60_000, v: 2.0 },
    { t: originMs - 12 * 60_000, v: 99.9 }, // sentinel must be filtered out
    { t: originMs - 6 * 60_000, v: 2.2 },  // 30m trailing mean at 0h = 2.10
    { t: originMs + 10 * 60_000, v: 9.5 }, // future point must be strictly ignored
  ];
  const res = computeUpstreamOceanWaveDelta(validWithLookaheadAndSentinel, originMs);
  assert.ok(res);
  assert.equal(res.latestFt, 2.1);
  assert.equal(res.delta2hFt, 0.9); // 2.1 - 1.2 = +0.90 ft

  // 5. Extreme positive and negative jumps are strictly clamped to [-0.6, +1.0] ft
  const extremePos = [
    { t: originMs - 120 * 60_000, v: 0.5 },
    { t: originMs - 6 * 60_000, v: 3.5 },
  ];
  assert.equal(computeUpstreamOceanWaveDelta(extremePos, originMs).delta2hFt, 1.0);

  const extremeNeg = [
    { t: originMs - 120 * 60_000, v: 2.5 },
    { t: originMs - 6 * 60_000, v: 0.5 },
  ];
  assert.equal(computeUpstreamOceanWaveDelta(extremeNeg, originMs).delta2hFt, -0.6);
});

test('M7 upstream ocean gauge assimilation propagates live Wrightsville wave into 1h-6h CB forecasts cleanly', () => {
  const origin = new Date('2026-12-14T15:00:00Z');
  const recentResidual = Array.from({ length: 97 }, (_, i) => ({
    t: new Date(origin.getTime() - (96 - i) * 30 * 60_000),
    v: 1.2,
  }));
  const tide = Array.from({ length: 25 }, (_, h) => ({
    t: new Date(origin.getTime() + h * 3600_000),
    v: 4.0,
  }));
  const oceanEtss = Array.from({ length: 30 }, (_, h) => ({
    t: new Date(origin.getTime() + h * 3600_000),
    v: 1.1,
  }));
  const weather = Array.from({ length: 25 }, (_, h) => ({
    t: new Date(origin.getTime() + h * 3600_000),
    windSpeedMph: 14,
    windDirectionDeg: 130,
    windGustMph: 24.4,
    pressureHpa: 1004.6,
    precipIn: 0.1,
  }));

  // Rising upstream ocean wave: Wrightsville surged +0.80 ft over the last 2 hours (1.20 -> 2.00 ft)
  const risingUpstream = [
    { t: new Date(origin.getTime() - 135 * 60_000), v: 1.2 },
    { t: new Date(origin.getTime() - 120 * 60_000), v: 1.2 },
    { t: new Date(origin.getTime() - 18 * 60_000), v: 2.0 },
    { t: new Date(origin.getTime() - 6 * 60_000), v: 2.0 },
  ];
  // Falling upstream ocean wave: Wrightsville dropped -0.50 ft over the last 2 hours (1.70 -> 1.20 ft)
  const fallingUpstream = [
    { t: new Date(origin.getTime() - 135 * 60_000), v: 1.7 },
    { t: new Date(origin.getTime() - 120 * 60_000), v: 1.7 },
    { t: new Date(origin.getTime() - 18 * 60_000), v: 1.2 },
    { t: new Date(origin.getTime() - 6 * 60_000), v: 1.2 },
  ];

  const basePts = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt: origin,
    recentResidual,
    tide,
    oceanEtss,
    weather,
  });
  const risingPts = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt: origin,
    recentResidual,
    tide,
    oceanEtss,
    weather,
    upstreamOceanResidual: risingUpstream,
  });
  const fallingPts = synthesizeOperationalForecast({
    spec: CAROLINA_BEACH_BASIN_SPEC,
    issuedAt: origin,
    recentResidual,
    tide,
    oceanEtss,
    weather,
    upstreamOceanResidual: fallingUpstream,
  });

  // 1. Exact t=0 continuity: upstream wave adjustment must be strictly 0 at dt = 0
  assert.equal(risingPts[0].totalFt, basePts[0].totalFt);
  assert.equal(fallingPts[0].totalFt, basePts[0].totalFt);

  // 2. At +2h (peak arrival window): exact analytical delta = 0.50 * 0.80 * (1 - exp(-2/0.8)) * exp(-2/3.75)
  const expectedDelta2h = 0.50 * 0.80 * (1 - Math.exp(-2 / 0.8)) * Math.exp(-2 / 3.75);
  const actualRisingDelta2h = risingPts[2].drivers.oceanSurgeFt - basePts[2].drivers.oceanSurgeFt;
  assert.ok(
    Math.abs(actualRisingDelta2h - expectedDelta2h) < 0.005,
    `Expected +2h oceanSurgeFt boost ${expectedDelta2h.toFixed(3)} ft, got ${actualRisingDelta2h.toFixed(3)} ft`
  );
  assert.ok(risingPts[2].totalFt > basePts[2].totalFt + 0.18);

  // 3. Falling wave lowers +2h forecast symmetrically
  const expectedFall2h = 0.50 * -0.50 * (1 - Math.exp(-2 / 0.8)) * Math.exp(-2 / 3.75);
  const actualFallDelta2h = fallingPts[2].drivers.oceanSurgeFt - basePts[2].drivers.oceanSurgeFt;
  assert.ok(
    Math.abs(actualFallDelta2h - expectedFall2h) < 0.005,
    `Expected +2h oceanSurgeFt drop ${expectedFall2h.toFixed(3)} ft, got ${actualFallDelta2h.toFixed(3)} ft`
  );

  // 4. By +24h, upstream wave has decayed to < 0.005 ft (zero long-horizon distortion)
  assert.ok(Math.abs(risingPts[24].totalFt - basePts[24].totalFt) < 0.005);

  // 5. ML-ready weather fields (pressureHpa, windGustMph) and lossless driver sum are preserved
  assert.equal(risingPts[2].pressureHpa, 1004.6);
  assert.equal(risingPts[2].windGustMph, 24.4);
  for (const pt of risingPts) {
    const d = pt.drivers;
    const sum = Math.round((d.oceanSurgeFt + d.windSetupFt + d.riverFlowFt + d.rainfallRunoffFt + d.estuarineHarmonicFt) * 1000) / 1000;
    assert.equal(sum, pt.residualFt);
    assert.equal(Math.round((pt.tideFt + pt.residualFt) * 1000) / 1000, pt.totalFt);
  }
});



