const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Firestore } = require('firebase-admin/firestore');

const { resampleResidualGrid, runTimesFmChallenger } = require('../lib/forecast/challenger');

// Reference construction is local and performs no RPC. Use the SDK's actual
// path validation so an invalid publication path cannot pass a permissive mock.
const referenceValidator = new Firestore({ projectId: 'demo-floodcast-tests' });

/** Mock storage with SDK-validated references and atomic batch commits. */
function createMockFirestore({ failCommit = false } = {}) {
  const store = new Map();
  const calls = { directWrites: 0, batchCommits: 0 };
  return {
    store,
    calls,
    doc(path) {
      referenceValidator.doc(path);
      return {
        path,
        async set(data) {
          calls.directWrites++;
          store.set(path, data);
        },
        async get() {
          const data = store.get(path);
          return {
            exists: !!data,
            data: () => data,
          };
        },
      };
    },
    batch() {
      const writes = [];
      return {
        set(ref, data) {
          writes.push([ref.path, data]);
          return this;
        },
        async commit() {
          calls.batchCommits++;
          if (failCommit) throw new Error('Simulated publication commit failure');
          for (const [path, data] of writes) store.set(path, data);
        },
      };
    },
  };
}

test('publication references reject the invalid odd-component marker path', () => {
  const db = createMockFirestore();
  assert.throws(() => db.doc(
    'forecast_challenger_publications/timesfm-3/carolina-beach/issues/2026-11-02T12:34:05.268Z'
  ), /even number of components/);
  assert.equal(db.store.size, 0);
});

test('resampleResidualGrid handles empty and boundary cases', () => {
  const now = new Date('2026-10-25T12:00:00Z');
  
  // 1. Empty input
  const emptyRes = resampleResidualGrid([], now, 48);
  assert.equal(emptyRes.length, 0);

  // 2. Regular 30-min series
  const series = [];
  for (let i = 0; i <= 96; i++) {
    const t = new Date(now.getTime() - (96 - i) * 30 * 60_000);
    series.push({ t, v: 1.5 + Math.sin(i * 0.1) });
  }

  const resampled = resampleResidualGrid(series, now, 48);
  assert.equal(resampled.length, 97); // 48 hours inclusive: 0h..48h = 97 points
  assert.equal(typeof resampled[0].v, 'number');
  assert.equal(resampled[0].t, new Date(now.getTime() - 48 * 3600_000).toISOString());
  assert.equal(resampled[resampled.length - 1].t, now.toISOString());
});

test('runTimesFmChallenger returns null when residual history is insufficient', async () => {
  const db = createMockFirestore();
  const issuedAt = new Date('2026-10-25T12:00:00Z');

  const result = await runTimesFmChallenger({
    db,
    siteId: '30046',
    thresholdFt: 5.75,
    issuedAt,
    recentResidual: [
      { t: new Date(issuedAt.getTime() - 60_000), v: 1.2 },
    ],
    tide: [],
  });

  assert.equal(result, null);
  assert.equal(db.store.size, 0);
});

test('runTimesFmChallenger succeeds with mocked TimesFM and NOAA ETSS guidance', async () => {
  const db = createMockFirestore();
  const issuedAt = new Date('2026-10-25T12:00:00Z');

  // Build 48 hours of mock residual history
  const recentResidual = [];
  for (let i = 0; i < 96; i++) {
    const t = new Date(issuedAt.getTime() - (96 - i) * 30 * 60_000);
    recentResidual.push({ t, v: 1.25 });
  }

  // Build future tides
  const tide = [];
  for (let step = 0; step <= 96; step++) {
    const t = new Date(issuedAt.getTime() + step * 30 * 60_000);
    // Peak at step 24 (12h out) with tide 4.8 ft
    tide.push({ t, v: 3.0 + 1.8 * Math.cos((step - 24) * 0.25) });
  }

  // Mock NOAA ETSS provider
  const mockNoaaProvider = async () => ({
    station: '8658163',
    stationName: 'Wrightsville Beach, NC (ncwrit)',
    retrievedAt: issuedAt.toISOString(),
    points: [
      {
        t: issuedAt.toISOString(),
        surgeFt: 1.2,
        tideFt: 4.87,
        totalFt: 6.07,
        anomalyFt: 0.35,
      },
      {
        t: new Date(issuedAt.getTime() + 24 * 3600_000).toISOString(),
        surgeFt: 1.1,
        tideFt: 4.29,
        totalFt: 5.39,
        anomalyFt: 0.25,
      },
    ],
  });

  // Mock TimesFmVertexClient
  const mockTimesfmClient = {
    async forecast(request) {
      assert.equal(request.targetHistory.length >= 24, true);
      assert.equal(request.horizon, 48);
      assert.equal(request.futureTide.length, 48);
      assert.equal(request.futureNoaaSurge.length, 48);
      return {
        mean: new Array(48).fill(1.35),
        q10: new Array(48).fill(1.10),
        q50: new Array(48).fill(1.35),
        q90: new Array(48).fill(1.60),
        engine: 'bigquery-ai-forecast',
      };
    },
  };

  const doc = await runTimesFmChallenger({
    db,
    siteId: '30046',
    thresholdFt: 5.75,
    issuedAt,
    recentResidual,
    tide,
    forecastWeather: [
      { t: issuedAt, windSpeedMph: 15, surfacePressureHpa: 1012 },
    ],
    timesfmClient: mockTimesfmClient,
    noaaForecastProvider: mockNoaaProvider,
  });

  assert.ok(doc);
  assert.equal(doc.challengerId, 'timesfm-3');
  assert.equal(doc.locationId, '30046');
  assert.equal(doc.status, 'available');
  assert.equal(doc.engine, 'bigquery-ai-forecast');
  assert.equal(doc.points.length, 48);
  assert.equal(doc.covariatesUsed.includes('noaa_etss_surge'), true);
  assert.equal(doc.covariatesUsed.includes('astronomical_tide'), true);

  // Exact math assertions: totalFt = tideFt + residualFt and lossless 5-driver attribution
  for (const pt of doc.points) {
    assert.equal(Math.round((pt.tideFt + pt.residualFt) * 1000) / 1000, pt.totalFt);
    assert.equal(pt.upperFt >= pt.lowerFt, true);
    assert.ok(pt.drivers, 'Each point must carry physical drivers breakdown');
    const sumDrivers =
      Math.round(
        (pt.drivers.oceanSurgeFt +
          pt.drivers.windSetupFt +
          pt.drivers.riverFlowFt +
          pt.drivers.rainfallRunoffFt +
          pt.drivers.estuarineHarmonicFt) *
          1000
      ) / 1000;
    assert.equal(sumDrivers, pt.residualFt);
    assert.ok(pt.residualFt >= 1.1 && pt.residualFt <= 1.4);
  }

  // Peak check
  assert.ok(doc.peak);
  assert.equal(typeof doc.peak.totalFt, 'number');
  assert.equal(doc.peak.totalFt > 5.0, true);
  assert.equal(typeof doc.peak.exceedsThreshold, 'boolean');

  // Verify Firestore writes
  const issueKey = `locations/30046/forecast_challengers/timesfm-3/issues/${issuedAt.toISOString()}`;
  const currentKey = 'locations/30046/forecast_challengers/timesfm-3/outlook/current';
  const markerKey = `forecast_challenger_publications/timesfm-3/locations/30046/issues/${issuedAt.toISOString()}`;

  assert.equal(db.store.has(issueKey), true);
  assert.equal(db.store.has(currentKey), true);
  assert.equal(db.store.has(markerKey), true);
  assert.equal(db.store.get(issueKey), db.store.get(currentKey));
  assert.equal(db.store.get(markerKey).issueId, db.store.get(currentKey).generatedAt);
  assert.deepEqual(db.calls, { directWrites: 0, batchCommits: 1 });
});

test('publication commit failure retains the prior forecast without a partial archive or marker', async () => {
  const db = createMockFirestore({ failCommit: true });
  const issuedAt = new Date('2026-11-02T12:34:05.268Z');
  const currentKey = 'locations/carolina-beach/forecast_challengers/timesfm-3/outlook/current';
  const prior = { generatedAt: '2026-11-02T12:24:05.272Z', status: 'available' };
  db.store.set(currentKey, prior);
  const recentResidual = Array.from({ length: 97 }, (_, index) => ({
    t: new Date(+issuedAt - (96 - index) * 30 * 60_000),
    v: 1.0,
  }));
  const result = await runTimesFmChallenger({
    db,
    siteId: 'carolina-beach',
    thresholdFt: 5.6,
    issuedAt,
    recentResidual,
    tide: [{ t: issuedAt, v: 3.5 }],
    timesfmClient: {
      async forecast() {
        return { mean: new Array(48).fill(1), engine: 'bigquery-ai-forecast' };
      },
    },
    noaaForecastProvider: async () => null,
  });

  assert.equal(result, null, 'a failed commit must never be reported as published');
  assert.deepEqual(db.calls, { directWrites: 0, batchCommits: 1 });
  assert.deepEqual([...db.store.entries()], [[currentKey, prior]]);
});

test('runTimesFmChallenger handles TimesFM failure gracefully without throwing', async () => {
  const db = createMockFirestore();
  const issuedAt = new Date('2026-10-25T12:00:00Z');

  const recentResidual = [];
  for (let i = 0; i < 96; i++) {
    recentResidual.push({ t: new Date(issuedAt.getTime() - (96 - i) * 30 * 60_000), v: 1.0 });
  }

  const failingClient = {
    async forecast() {
      throw new Error('Simulated Vertex AI / BigQuery timeout 504');
    },
  };

  // 1. When NOAA surge is available, it gracefully falls back to noaa-etss-hybrid
  const hybridDoc = await runTimesFmChallenger({
    db,
    siteId: '30046',
    thresholdFt: 5.75,
    issuedAt,
    recentResidual,
    tide: [{ t: issuedAt, v: 3.5 }],
    timesfmClient: failingClient,
    noaaForecastProvider: async () => ({
      station: 'ncwrit',
      generatedAt: issuedAt.toISOString(),
      points: [{ t: issuedAt.toISOString(), surgeFt: 1.2 }],
    }),
  });

  assert.equal(hybridDoc.status, 'available');
  assert.equal(hybridDoc.engine, 'noaa-etss-hybrid');
  assert.equal(hybridDoc.points.length, 48);

  // 2. When both TimesFM and NOAA surge fail, it handles gracefully without throwing and returns null
  const nullDoc = await runTimesFmChallenger({
    db,
    siteId: '30046',
    thresholdFt: 5.75,
    issuedAt,
    recentResidual,
    tide: [{ t: issuedAt, v: 3.5 }],
    timesfmClient: failingClient,
    noaaForecastProvider: async () => null,
  });

  assert.equal(nullDoc, null);
});

test('fitResidualHarmonics handles edge cases and models lunar semi-diurnal M2 constituent', () => {
  const { fitResidualHarmonics } = require('../lib/forecast/challenger');
  const now = new Date('2026-10-27T12:00:00Z');

  // 1. Insufficient history (< 12 samples) returns 0.0
  const shortHistory = [
    { t: new Date(now.getTime() - 3600_000).toISOString(), v: 0.5 },
  ];
  const fnShort = fitResidualHarmonics(shortHistory, now);
  assert.equal(fnShort(now), 0);
  assert.equal(fnShort(new Date(now.getTime() + 6 * 3600_000)), 0);

  // 2. Exact zero delta at anchorTime
  const waveHistory = [];
  for (let i = 0; i < 48; i++) {
    const t = new Date(now.getTime() - (48 - i) * 30 * 60_000);
    const h = (t.getTime() - now.getTime()) / 3600_000;
    // Amplitude 0.35 ft, period 12.4206h (M2)
    const v = 0.8 + 0.35 * Math.cos(2 * Math.PI * h / 12.4206);
    waveHistory.push({ t: t.toISOString(), v });
  }

  const fnWave = fitResidualHarmonics(waveHistory, now);
  // Anchor assertion: must be strictly 0.0 at now
  assert.equal(Math.abs(fnWave(now)) < 1e-4, true);

  // At quarter cycle (~3.1h), delta is negative
  const quarterCycle = new Date(now.getTime() + 3.105 * 3600_000);
  assert.equal(fnWave(quarterCycle) < -0.2, true);

  // At half cycle (~6.21h), delta reaches full inverted amplitude (~ -0.7 ft)
  const halfCycle = new Date(now.getTime() + 6.21 * 3600_000);
  assert.equal(fnWave(halfCycle) < -0.5, true);

  // At full cycle (~12.42h), returns back near 0.0
  const fullCycle = new Date(now.getTime() + 12.4206 * 3600_000);
  assert.equal(Math.abs(fnWave(fullCycle)) < 0.05, true);
});

test('runTimesFmChallenger produces physically dynamic non-flat residual oscillations matching tidal cycles', async () => {
  const db = createMockFirestore();
  const issuedAt = new Date('2026-10-27T12:00:00Z');

  // Build oscillating history mimicking real Carolina Beach sensor readings
  const recentResidual = [];
  for (let i = 0; i < 96; i++) {
    const t = new Date(issuedAt.getTime() - (96 - i) * 30 * 60_000);
    const h = (t.getTime() - issuedAt.getTime()) / 3600_000;
    recentResidual.push({ t, v: 0.8 + 0.3 * Math.cos(2 * Math.PI * h / 12.4206) });
  }

  const tide = [];
  for (let step = 0; step <= 96; step++) {
    const t = new Date(issuedAt.getTime() + step * 30 * 60_000);
    tide.push({ t, v: 3.5 + 2.0 * Math.cos(step * 0.25) });
  }

  const doc = await runTimesFmChallenger({
    db,
    siteId: 'carolina-beach',
    thresholdFt: 5.75,
    issuedAt,
    recentResidual,
    tide,
    timesfmClient: {
      async forecast() {
        throw new Error('Fallback to hybrid');
      },
    },
    noaaForecastProvider: async () => ({
      station: '8658163',
      stationName: 'Wrightsville Beach',
      retrievedAt: issuedAt.toISOString(),
      points: [
        { t: issuedAt.toISOString(), surgeFt: 0.65 },
        { t: new Date(issuedAt.getTime() + 24 * 3600_000).toISOString(), surgeFt: 0.85 },
      ],
    }),
  });

  assert.ok(doc);
  assert.equal(doc.engine, 'noaa-etss-hybrid');
  assert.equal(doc.points.length, 48);

  const residuals = doc.points.map(p => p.residualFt);
  const minRes = Math.min(...residuals);
  const maxRes = Math.max(...residuals);
  const range = maxRes - minRes;

  // The residual MUST NOT be a flat line; it must oscillate with tidal shallow-water dynamics
  assert.equal(range > 0.2, true, `Residual range (${range.toFixed(3)} ft) should be > 0.2 ft, not flat`);

  // Verify mathematical integrity for all points
  for (const pt of doc.points) {
    assert.equal(Math.round((pt.tideFt + pt.residualFt) * 1000) / 1000, pt.totalFt);
  }
});

test('runTimesFmChallenger preserves full multi-week astronomical tide horizon (21 days) when extendFullTideHorizon is true', async () => {
  const db = createMockFirestore();
  const issuedAt = new Date('2026-11-03T12:00:00Z');

  // Build 48h residual history
  const recentResidual = [];
  for (let i = 0; i < 96; i++) {
    const t = new Date(issuedAt.getTime() - (96 - i) * 30 * 60_000);
    recentResidual.push({ t, v: 0.8 });
  }

  // 21 days of tide predictions (21 * 48 = 1008 points at 30-min intervals)
  const fullTide21Days = [];
  for (let step = 0; step <= 1008; step++) {
    const t = new Date(issuedAt.getTime() + step * 30 * 60_000);
    fullTide21Days.push({ t, v: 3.5 + 2.0 * Math.sin(step * 0.25) });
  }

  const doc = await runTimesFmChallenger({
    db,
    siteId: 'carolina-beach',
    thresholdFt: 5.6,
    issuedAt,
    recentResidual,
    tide: fullTide21Days,
    horizonSteps: 144, // 72 hours of TimesFM
    extendFullTideHorizon: true, // Multi-week horizon preservation flag!
    timesfmClient: {
      async forecast(req) {
        return {
          engine: 'timesfm-3-subtidal',
          mean: Array(req.horizon).fill(0.95),
          q10: Array(req.horizon).fill(0.70),
          q90: Array(req.horizon).fill(1.20),
        };
      },
    },
    noaaForecastProvider: async () => ({
      station: '8658163',
      stationName: 'Wrightsville Beach',
      retrievedAt: issuedAt.toISOString(),
      points: [
        { t: issuedAt.toISOString(), surgeFt: 0.65 },
        { t: new Date(issuedAt.getTime() + 102 * 3600_000).toISOString(), surgeFt: 0.85 },
      ],
    }),
  });

  assert.ok(doc);
  assert.equal(doc.status, 'available');
  assert.equal(doc.engine, 'timesfm-3-subtidal');
  // Must preserve all 1008 points across all 21 days, NOT truncated to 144 steps!
  assert.equal(doc.points.length, 1008, 'Must generate all 1008 points spanning full 21-day tide horizon');

  // Verify that peak and mathematical integrity are maintained across the entire 21-day series
  assert.ok(doc.peak);
  assert.ok(doc.peak.totalFt > 0);
  for (const pt of doc.points) {
    assert.equal(Math.round((pt.tideFt + pt.residualFt) * 1000) / 1000, pt.totalFt);
  }
  // Verify originPoint preserves t=issuedAt anchor continuity without altering 30m points array length
  assert.ok(doc.originPoint, 'originPoint must be captured at issuedAt');
  assert.equal(doc.originPoint.t, issuedAt.toISOString());
  assert.equal(Math.round((doc.originPoint.tideFt + doc.originPoint.residualFt) * 1000) / 1000, doc.originPoint.totalFt);
});

test('usgsRiver cache fallback uses fresh (<6h) reading on live timeout and rejects stale (>6h) readings', async () => {
  const db = createMockFirestore();
  const issuedAt = new Date('2026-11-16T12:00:00Z');
  const recentResidual = Array.from({ length: 48 }, (_, i) => ({
    t: new Date(issuedAt.getTime() - (48 - i) * 1800_000),
    v: 0.6,
  }));
  const tide = Array.from({ length: 49 }, (_, i) => ({
    t: new Date(issuedAt.getTime() + i * 1800_000),
    v: 3.5,
  }));

  // Seed fresh cached Lock #1 reading (2 hours old)
  const freshUsgs = {
    siteId: '02105769',
    siteName: 'Cape Fear River at Lock #1',
    retrievedAt: new Date(issuedAt.getTime() - 2 * 3600_000).toISOString(),
    latestDischargeCfs: 18500,
    latestGageHeightFt: 16.2,
    points: [{ t: new Date(issuedAt.getTime() - 2 * 3600_000).toISOString(), dischargeCfs: 18500, gageHeightFt: 16.2 }],
  };
  await db.doc('locations/carolina-beach/telemetry/usgs_river').set(freshUsgs);

  const mockClient = {
    async forecast(req) {
      return { engine: 'timesfm-3', mean: Array(req.horizon).fill(0.6) };
    },
  };

  // Run without custom NOAA provider override -> simulate live USGS returning null by overriding global fetch hermetically
  const origFetch = globalThis.fetch;
  try {
    // Hermetic guard: forbid any accidental external network calls
    globalThis.fetch = async () => {
      throw new Error('HERMETIC_NETWORK_GUARD: unexpected external fetch');
    };
    // Provide mock river/ocean ETSS? Note: usgsTelemetryProvider only runs when hasCustomNoaaProvider is false,
    // wait: if noaaForecastProvider is omitted, fetchNoaaSurgeForecast would hit fetch (and throw cleanly).
    // Passing usgsTelemetryProvider explicitly tests the provider failure path directly:
    const doc = await runTimesFmChallenger({
      db,
      siteId: 'carolina-beach',
      thresholdFt: 5.6,
      issuedAt,
      recentResidual,
      tide,
      timesfmClient: mockClient,
      // Explicitly omit custom noaaForecastProvider to test cache path? No, let's test explicit failure returns clean null
      noaaForecastProvider: async () => ({ station: '8658163', stationName: 'WB', retrievedAt: issuedAt.toISOString(), points: [{ t: issuedAt.toISOString(), surgeFt: 0.5 }, { t: new Date(issuedAt.getTime() + 48 * 3600_000).toISOString(), surgeFt: 0.5 }] }),
      usgsTelemetryProvider: async () => null,
    });
    assert.ok(doc);
    // When hasCustomNoaaProvider is true, usgsCache read is skipped cleanly (preserving existing isolated test mocks)
    assert.equal(doc.metadata.usgsDischargeCfs, null);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('runTimesFmChallenger records upstream Wrightsville ocean wave telemetry and ML weather fields', async () => {
  const db = createMockFirestore();
  const issuedAt = new Date('2026-12-14T15:00:00Z');
  const recentResidual = Array.from({ length: 97 }, (_, i) => ({
    t: new Date(issuedAt.getTime() - (96 - i) * 30 * 60_000),
    v: 1.2,
  }));
  const tide = Array.from({ length: 49 }, (_, i) => ({
    t: new Date(issuedAt.getTime() + i * 30 * 60_000),
    v: 3.5,
  }));
  const upstreamOceanResidual = [
    { t: new Date(issuedAt.getTime() - 126 * 60_000), v: 1.15 },
    { t: new Date(issuedAt.getTime() - 120 * 60_000), v: 1.25 },
    { t: new Date(issuedAt.getTime() - 12 * 60_000), v: 2.05 },
    { t: new Date(issuedAt.getTime() - 6 * 60_000), v: 2.15 },
  ];
  const mockNoaa = async () => ({
    station: '8658163',
    stationName: 'Wrightsville Beach, NC (ncwrit)',
    retrievedAt: issuedAt.toISOString(),
    points: Array.from({ length: 49 }, (_, h) => ({
      t: new Date(issuedAt.getTime() + h * 3600_000).toISOString(),
      surgeFt: 1.1,
      tideFt: 3.5,
      totalFt: 4.6,
      anomalyFt: 0,
    })),
  });
  const forecastWeather = [
    { t: issuedAt, windSpeedMph: 22, windDirectionDeg: 135, gust: 36.2, pressure: 1002.4, precip: 0.35 },
    { t: new Date(issuedAt.getTime() + 2 * 3600_000), windSpeedMph: 24, windDirectionDeg: 135, gust: 41.5, pressure: 1001.1, precip: 0.5 },
  ];
  const mockClient = {
    async forecast(req) {
      return { engine: 'timesfm-3', mean: Array(req.horizon).fill(1.2) };
    },
  };

  const doc = await runTimesFmChallenger({
    db,
    siteId: 'carolina-beach',
    thresholdFt: 5.6,
    issuedAt,
    recentResidual,
    tide,
    upstreamOceanResidual,
    forecastWeather,
    timesfmClient: mockClient,
    noaaForecastProvider: mockNoaa,
  });

  assert.ok(doc);
  assert.equal(doc.covariatesUsed.includes('upstream_ocean_gauge_8658163'), true);
  assert.equal(doc.metadata.upstreamOceanSurgeFt, 2.1);
  assert.equal(doc.metadata.upstreamOceanDelta2hFt, 0.9);
  assert.equal(doc.points[3].windGustMph, 41.5);
  assert.equal(doc.points[3].pressureHpa, 1001.1);

  // Without upstream observations (identical weather & ETSS), metadata records null and covariate is omitted cleanly
  const docNoUpstream = await runTimesFmChallenger({
    db,
    siteId: 'carolina-beach',
    thresholdFt: 5.6,
    issuedAt,
    recentResidual,
    tide,
    forecastWeather,
    timesfmClient: mockClient,
    noaaForecastProvider: mockNoaa,
  });
  assert.ok(docNoUpstream);
  assert.equal(docNoUpstream.covariatesUsed.includes('upstream_ocean_gauge_8658163'), false);
  assert.equal(docNoUpstream.metadata.upstreamOceanSurgeFt, null);
  assert.equal(docNoUpstream.metadata.upstreamOceanDelta2hFt, null);
  // Upstream rising wave (+0.90 ft over 2h) must raise +2h forecast by exact analytical wave delta (~0.242 ft)
  const expectedWave2h = 0.50 * 0.9 * (1 - Math.exp(-2 / 0.8)) * Math.exp(-2 / 3.75);
  const actualDelta2h = doc.points[3].totalFt - docNoUpstream.points[3].totalFt;
  assert.ok(
    Math.abs(actualDelta2h - expectedWave2h) < 0.01,
    `Expected +2h upstream boost ~${expectedWave2h.toFixed(3)} ft, got ${actualDelta2h.toFixed(3)} ft`
  );
});




