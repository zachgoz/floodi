/**
 * Multi-Regime Coastal & Estuarine Basin Physics Engine
 *
 * Pure, runtime-agnostic TypeScript module shared between Cloud Functions and Frontend.
 * Models local water level at site x relative to reference NOAA harmonic station r:
 *
 *   eta_x(t) = T_r(t - phase) + S_ocean(t) + dS_basin(tau_axial, tau_onshore, dH_river, P_rain) + H_estuarine(t; M2, S1, M4)
 *
 * Supports four physical coastal regimes via site configuration:
 *   1. 'back-barrier-lagoon'    (e.g., Carolina Beach NC, Beaufort NC, Garden City / Murrells Inlet SC)
 *   2. 'open-coast'             (e.g., Wrightsville Beach NC, Kingfisher Pier SC)
 *   3. 'wind-lagoon'            (e.g., New Bern / Neuse-Pamlico Sound NC)
 *   4. 'compound-river-estuary' (e.g., Wilmington / Cape Fear NC, Charleston SC, Savannah GA)
 */

export type CoastalRegime =
  | 'back-barrier-lagoon'
  | 'open-coast'
  | 'wind-lagoon'
  | 'compound-river-estuary';

export interface BasinPhysicsSpec {
  locationId: string;
  regime: CoastalRegime;
  /** Bearing (deg from North, meteorological "coming FROM") that maximizes axial sound/estuary trapping */
  axialFetchBearingDeg: number;
  /** Bearing (deg from North) that maximizes coastal Ekman / onshore ocean setup */
  onshoreEkmanBearingDeg: number;
  /** Extra local basin amplification weight per unit axial wind stress (W/20)^2 * cos(dir - axial) */
  localAxialWindWeightFt: number;
  /** Direct subtidal wind surge weight when NOAA ETSS guidance is unavailable (>102h or wind-lagoon) */
  extendedAxialWindWeightFt: number;
  /** Direct subtidal onshore Ekman weight when NOAA ETSS guidance is unavailable */
  extendedOnshoreWindWeightFt: number;
  /** Inverse barometer response (ft per 10 hPa pressure drop below 1013.25 hPa; theoretical = 0.33) */
  inverseBarometerWeightFtPer10Hpa: number;
  /** Hydraulic coupling ratio [0..1] to river-mouth ETSS head (S_river - S_ocean), e.g. 0.24 across Snow's Cut */
  riverHeadCouplingWeight: number;
  /** Upstream USGS excess discharge response (ft per 10,000 cfs above baseflowCfs) */
  usgsExcessFlowWeightFtPer10kCfs: number;
  usgsBaseflowCfs: number;
  usgsTravelLagHours: number;
  /** Short-window (6h) rainfall stormwater runoff response (ft per inch of 6h rain) */
  rainfallRunoffWeightFtPerInch6h: number;
  /**
   * Measured calm-weather subtidal offset (ft) between local gauge and open-ocean ETSS.
   * When defined, Regime A relaxes the instantaneous t=0 origin bias (sOrigin - oceanAtOrigin)
   * smoothly toward calmOceanOffsetFt over originBiasDecayHours, avoiding the bias introduced
   * by mixing a 48h subtidalMean with an instantaneous oceanAtOrigin during rapid storm ramps.
   */
  calmOceanOffsetFt?: number;
  /** E-folding relaxation timescale (hours) for t=0 ETSS origin bias toward calmOceanOffsetFt (default 36h) */
  originBiasDecayHours?: number;
  /**
   * Asymmetric hydraulic retention fill timescale (hours) for back-barrier lagoons when ocean surge
   * is rising (ocean_raw >= state). Models finite inlet conveyance throttling sharp ocean spikes.
   */
  inletFillTauHours?: number;
  /**
   * Asymmetric hydraulic retention drainage timescale (hours) for back-barrier lagoons when ocean surge
   * is falling (ocean_raw < state). Models slow ebb flushing after onshore gales subside or flip offshore.
   */
  inletDrainTauHours?: number;
  /**
   * Direct coast-normal onshore wind bearing (deg from North, e.g. 135° SE perpendicular to Carolina Beach).
   * Used in Regime A to add positive-only onshore wind setup when coarse NOAA ETSS under-resolves mesoscale SE fronts.
   */
  directOnshoreBearingDeg?: number;
  /** Positive-only direct onshore wind setup weight in Regime A (ft per unit onshore stress > 0) */
  localDirectOnshoreWindWeightFt?: number;
  /** When true and direct onshore wind stress is active (> 0.1), clamps negative axial fetch wind to >= 0 */
  suppressNegativeAxialWhenOnshore?: boolean;
  /**
   * When true, Regime A passes incoming driver ramps (raw(t) - raw(0)) through immediately while relaxing
   * origin drivers via raw(0) * (1 - alpha), preventing (1 - alpha) from damping 3h-6h storm ramps.
   */
  useDeltaDriverForcing?: boolean;
  /**
   * Gain applied to the live 2-hour incoming open-ocean surge wave observed at the upstream NOAA ocean gauge
   * (e.g. Wrightsville Beach 8658163, ~60 minutes upstream of Carolina Beach Yacht Basin).
   * Symmetric, zero-mean in calm conditions, and bounded to [-0.6, +1.0] ft delta.
   */
  upstreamWaveGain?: number;
  /** Inlet arrival e-folding timescale (hours) for upstream ocean surge wave propagation (default 0.8h) */
  upstreamWaveArrivalTauHours?: number;
  /** Basin hydraulic decay e-folding timescale (hours) for upstream ocean surge wave persistence (default 3.75h) */
  upstreamWaveDecayTauHours?: number;
  /**
   * Shallow-water wave celerity tide-surge phase coupling (minutes advance per foot of positive subtidal surge).
   * Zero for open-coast, wind-lagoon, or sites where empirical crest timing already matches phase-aligned tables.
   */
  shallowWaterPhaseAdvanceMinPerFt?: number;
  /** Estuarine harmonic configuration */
  harmonics: {
    lookbackHours: number;
    includeM4: boolean;
    maxClampFt: number;
    /** Optional asymmetric lower clamp (ft) preventing perched-low-tide/phase leakage from depressing high-tide crests */
    minClampFt?: number;
    /** Optional exponential damping scale (ft) applied to negative (high-tide) harmonic values as positive surge deepens the inlet */
    negativeSurgeDampFt?: number;
  };
}

/**
 * Empirically calibrated & out-of-sample backtest-verified specification for Carolina Beach, NC
 * (Myrtle Grove Sound / Yacht Basin / Canal Dr, connected to Cape Fear River via Snow's Cut).
 * Re-calibrated Dec 14, 2026 (M6) against Nov 13–27 (calm + 7.72 ft NE Major Storm) and Dec 14 (6.66 ft SE Storm).
 */
export const CAROLINA_BEACH_BASIN_SPEC: BasinPhysicsSpec = {
  locationId: 'carolina-beach',
  regime: 'back-barrier-lagoon',
  axialFetchBearingDeg: 25,       // NNE wind down Myrtle Grove Sound straight into CB Yacht Basin
  onshoreEkmanBearingDeg: 70,     // ENE along-shelf Ekman transport
  directOnshoreBearingDeg: 130,   // Direct SE onshore normal to Carolina Beach / Cape Fear coast (active within ±60°: 070°-190°)
  localAxialWindWeightFt: 0.08,   // Extra local basin trapping above open-ocean Wrightsville ETSS
  localDirectOnshoreWindWeightFt: 0.25, // Positive-only SE onshore wind setup compensating for coarse ETSS under-prediction
  suppressNegativeAxialWhenOnshore: true, // Never subtract negative NNE axial wind during SE/SSE onshore gales
  useDeltaDriverForcing: true,    // Pass incoming 3h-6h wind/rain/river storm ramps through without (1 - alpha) damping
  upstreamWaveGain: 0.50,         // Propagate live 2h Wrightsville (8658163) open-ocean surge wave arriving ~60m ahead of CB
  upstreamWaveArrivalTauHours: 0.8,
  upstreamWaveDecayTauHours: 3.75,
  extendedAxialWindWeightFt: 0.95,// Full NNE wind setup for Days 5-16 beyond 102h ETSS window
  extendedOnshoreWindWeightFt: 0.24,
  inverseBarometerWeightFtPer10Hpa: 0.30,
  riverHeadCouplingWeight: 0.24,  // Empirical 24% Wilmington Cape Fear / 76% Wrightsville Ocean across Snow's Cut
  usgsExcessFlowWeightFtPer10kCfs: 0.06,
  usgsBaseflowCfs: 1500,
  usgsTravelLagHours: 18,
  rainfallRunoffWeightFtPerInch6h: 0.08,
  calmOceanOffsetFt: 0.05,        // Measured calm FIMAN - NOAA(t-60m) = +0.4" (+0.03 ft)
  originBiasDecayHours: 36,       // Smoothly relax t=0 basin-vs-ETSS offset over 36h
  inletFillTauHours: 2.0,         // Faster inlet inflow during N/NE surge onset
  inletDrainTauHours: 6.0,        // Slower Myrtle Grove Sound ebb drainage after wind flip
  shallowWaterPhaseAdvanceMinPerFt: 0, // Verified Nov 13–27: crests arrive +8.2m (calm) / +8.5m (storm) vs +60m astro tide
  harmonics: {
    lookbackHours: 48,
    includeM4: true,
    maxClampFt: 1.5,
    minClampFt: -0.18,            // Preserve +0.4..+0.7 ft perched low tides without chopping high-tide storm crests
    negativeSurgeDampFt: 1.5,     // Relax negative high-tide harmonic excursion as positive surge deepens the inlet
  },
};

/** Multi-region presets demonstrating plug-and-play extensibility across all four coastal regimes */
export const MULTI_REGION_BASIN_SPECS: Record<string, BasinPhysicsSpec> = {
  'carolina-beach': CAROLINA_BEACH_BASIN_SPEC,
  'beaufort-nc': {
    locationId: 'beaufort-nc',
    regime: 'back-barrier-lagoon',
    axialFetchBearingDeg: 40, // NE wind down Core / Back Sound into Taylor's Creek
    onshoreEkmanBearingDeg: 110,
    localAxialWindWeightFt: 0.12,
    extendedAxialWindWeightFt: 0.75,
    extendedOnshoreWindWeightFt: 0.25,
    inverseBarometerWeightFtPer10Hpa: 0.32,
    riverHeadCouplingWeight: 0,
    usgsExcessFlowWeightFtPer10kCfs: 0,
    usgsBaseflowCfs: 0,
    usgsTravelLagHours: 0,
    rainfallRunoffWeightFtPerInch6h: 0.14, // Front St gravity storm-drain backup at high tide
    shallowWaterPhaseAdvanceMinPerFt: 14.0,
    harmonics: { lookbackHours: 48, includeM4: true, maxClampFt: 1.2 },
  },
  'garden-city-sc': {
    locationId: 'garden-city-sc',
    regime: 'back-barrier-lagoon',
    axialFetchBearingDeg: 45, // NE wind into Murrells Inlet marsh lagoon
    onshoreEkmanBearingDeg: 95,
    localAxialWindWeightFt: 0.10,
    extendedAxialWindWeightFt: 0.85,
    extendedOnshoreWindWeightFt: 0.30,
    inverseBarometerWeightFtPer10Hpa: 0.32,
    riverHeadCouplingWeight: 0,
    usgsExcessFlowWeightFtPer10kCfs: 0,
    usgsBaseflowCfs: 0,
    usgsTravelLagHours: 0,
    rainfallRunoffWeightFtPerInch6h: 0.10,
    shallowWaterPhaseAdvanceMinPerFt: 16.0,
    harmonics: { lookbackHours: 48, includeM4: true, maxClampFt: 1.8 }, // Mesotidal 5.0-6.5+ ft range
  },
  'new-bern-nc': {
    locationId: 'new-bern-nc',
    regime: 'wind-lagoon',
    axialFetchBearingDeg: 115, // ESE wind up 35-mile Neuse River / Pamlico Sound fetch
    onshoreEkmanBearingDeg: 75,
    localAxialWindWeightFt: 0.45,
    extendedAxialWindWeightFt: 1.45, // Wind seiche dominates 90%+ of variance
    extendedOnshoreWindWeightFt: 0.40,
    inverseBarometerWeightFtPer10Hpa: 0.30,
    riverHeadCouplingWeight: 0.35,
    usgsExcessFlowWeightFtPer10kCfs: 0.22, // Neuse River USGS 02091814 Fort Barnwell
    usgsBaseflowCfs: 2500,
    usgsTravelLagHours: 24,
    rainfallRunoffWeightFtPerInch6h: 0.12,
    shallowWaterPhaseAdvanceMinPerFt: 0, // Non-tidal wind lagoon
    harmonics: { lookbackHours: 48, includeM4: false, maxClampFt: 0.6 },
  },
  'wilmington-nc': {
    locationId: 'wilmington-nc',
    regime: 'compound-river-estuary',
    axialFetchBearingDeg: 185, // S/SSW wind pushing up Cape Fear River channel + NE ocean setup
    onshoreEkmanBearingDeg: 55,
    localAxialWindWeightFt: 0.12,
    extendedAxialWindWeightFt: 0.65,
    extendedOnshoreWindWeightFt: 0.55,
    inverseBarometerWeightFtPer10Hpa: 0.30,
    riverHeadCouplingWeight: 1.0, // Direct ncwilm river ETSS station
    usgsExcessFlowWeightFtPer10kCfs: 0.28, // Direct Cape Fear River Lock #1 discharge
    usgsBaseflowCfs: 1500,
    usgsTravelLagHours: 14,
    rainfallRunoffWeightFtPerInch6h: 0.12,
    shallowWaterPhaseAdvanceMinPerFt: 10.0,
    harmonics: { lookbackHours: 48, includeM4: true, maxClampFt: 1.6 },
  },
  'charleston-sc': {
    locationId: 'charleston-sc',
    regime: 'compound-river-estuary',
    axialFetchBearingDeg: 65, // ENE/NE wind into Charleston Harbor (Ashley/Cooper confluence)
    onshoreEkmanBearingDeg: 90,
    localAxialWindWeightFt: 0.14,
    extendedAxialWindWeightFt: 0.95,
    extendedOnshoreWindWeightFt: 0.35,
    inverseBarometerWeightFtPer10Hpa: 0.32,
    riverHeadCouplingWeight: 1.0,
    usgsExcessFlowWeightFtPer10kCfs: 0.18,
    usgsBaseflowCfs: 3000,
    usgsTravelLagHours: 18,
    rainfallRunoffWeightFtPerInch6h: 0.15,
    shallowWaterPhaseAdvanceMinPerFt: 8.0,
    harmonics: { lookbackHours: 48, includeM4: true, maxClampFt: 1.8 },
  },
  'savannah-ga': {
    locationId: 'savannah-ga',
    regime: 'compound-river-estuary',
    axialFetchBearingDeg: 75, // ENE wind into Savannah River entrance / Fort Pulaski
    onshoreEkmanBearingDeg: 100,
    localAxialWindWeightFt: 0.15,
    extendedAxialWindWeightFt: 1.05,
    extendedOnshoreWindWeightFt: 0.35,
    inverseBarometerWeightFtPer10Hpa: 0.32,
    riverHeadCouplingWeight: 1.0,
    usgsExcessFlowWeightFtPer10kCfs: 0.20,
    usgsBaseflowCfs: 6500,
    usgsTravelLagHours: 30,
    rainfallRunoffWeightFtPerInch6h: 0.12,
    shallowWaterPhaseAdvanceMinPerFt: 8.0,
    harmonics: { lookbackHours: 48, includeM4: true, maxClampFt: 2.0 }, // Macro/mesotidal ~6.9 ft range
  },
};

// Aliases matching frontend LOCATIONS registry keys
MULTI_REGION_BASIN_SPECS['beaufort'] = MULTI_REGION_BASIN_SPECS['beaufort-nc'];
MULTI_REGION_BASIN_SPECS['garden-city'] = MULTI_REGION_BASIN_SPECS['garden-city-sc'];
MULTI_REGION_BASIN_SPECS['new-bern'] = MULTI_REGION_BASIN_SPECS['new-bern-nc'];
MULTI_REGION_BASIN_SPECS['wilmington'] = MULTI_REGION_BASIN_SPECS['wilmington-nc'];
MULTI_REGION_BASIN_SPECS['charleston'] = MULTI_REGION_BASIN_SPECS['charleston-sc'];
MULTI_REGION_BASIN_SPECS['savannah'] = MULTI_REGION_BASIN_SPECS['savannah-ga'];

export interface SurgeDriversBreakdown {
  /** Regional ocean storm surge + baseline subtidal sea level anomaly (ft) */
  oceanSurgeFt: number;
  /** Directional wind-fetch basin trapping & barometric setup (ft) */
  windSetupFt: number;
  /** Upstream river hydraulic head / Snow's Cut backwater & USGS discharge (ft) */
  riverFlowFt: number;
  /** Local rainfall stormwater runoff contribution (ft) */
  rainfallRunoffFt: number;
  /** Localized M2 + S1 + M4 shallow-water estuarine tidal harmonic wave (ft) */
  estuarineHarmonicFt: number;
}

export interface BasinWeatherSample {
  t: Date | string | number;
  windSpeedMph?: number;
  windDirectionDeg?: number;
  windGustMph?: number;
  pressureHpa?: number;
  precipIn?: number;
}

export interface TimeValueSample {
  t: Date | string | number;
  v: number;
}

export interface SynthesizedForecastPoint {
  t: string;
  totalFt: number;
  tideFt: number;
  residualFt: number;
  noaaSurgeFt?: number;
  riverSurgeFt?: number;
  lowerFt: number;
  upperFt: number;
  windSpeedMph?: number;
  windDirectionDeg?: number;
  windGustMph?: number;
  pressureHpa?: number;
  precipIn?: number;
  drivers: SurgeDriversBreakdown;
}

const DEG_TO_RAD = Math.PI / 180;
const HALF_M2_MS = 6.2103 * 3600_000;

/**
 * Computes normalized quadratic directional wind stress:
 *   tau = (clamp(W, 0, 95) / 20)^2 * Cd(W) * cos(windDir - targetBearing)
 * Incorporates coastal boundary-layer aerodynamic drag parameterization Cd(W)
 * to capture non-linear shallow-water wave steepening and wind setup.
 * Bounded and NaN-safe; 20 mph dead-on wind yields tau = +1.10.
 */
export function directionalWindStress(
  windSpeedMph: number | undefined | null,
  windDirectionDeg: number | undefined | null,
  targetBearingDeg: number
): number {
  if (
    typeof windSpeedMph !== 'number' ||
    !Number.isFinite(windSpeedMph) ||
    windSpeedMph <= 0 ||
    typeof windDirectionDeg !== 'number' ||
    !Number.isFinite(windDirectionDeg)
  ) {
    return 0;
  }
  const clampedW = Math.min(95, Math.max(0, windSpeedMph));
  const projection = Math.cos((windDirectionDeg - targetBearingDeg) * DEG_TO_RAD);
  // Coastal boundary layer aerodynamic drag parameterization Cd(W).
  // Normalized to 1.0 at reference 20 mph wind speed.
  // Wave steepening along shallow sound fetch increases surface roughness z0 above 20 mph.
  // Calibrated from Carolina Beach squall-regime backtests (proposal prop-drag-2026-11-06):
  // Slope increased from 0.020 to 0.025 to close the ~3.2" squall-regime peak error gap.
  const cdFactor = Math.min(2.0, Math.max(1.0, 1.0 + 0.025 * Math.max(0, clampedW - 20)));
  const stress = Math.pow(clampedW / 20, 2) * cdFactor * projection;
  return Math.max(-4.5, Math.min(4.5, stress));
}

function toSortedMsSeries(samples: TimeValueSample[]): Array<{ tMs: number; v: number }> {
  const out: Array<{ tMs: number; v: number }> = [];
  for (const s of samples || []) {
    if (!s || typeof s.v !== 'number' || !Number.isFinite(s.v)) continue;
    const tMs = new Date(s.t).getTime();
    if (Number.isFinite(tMs)) out.push({ tMs, v: s.v });
  }
  out.sort((a, b) => a.tMs - b.tMs);
  return out;
}

function linearInterpMs(
  sorted: Array<{ tMs: number; v: number }>,
  tMs: number,
  maxGapMs = 3 * 3600_000
): number | null {
  if (!sorted.length || !Number.isFinite(tMs)) return null;
  if (tMs < sorted[0].tMs || tMs > sorted[sorted.length - 1].tMs) return null;
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].tMs === tMs) return sorted[mid].v;
    if (sorted[mid].tMs < tMs) lo = mid + 1;
    else hi = mid - 1;
  }
  const a = sorted[hi];
  const b = sorted[lo];
  if (!a || !b || b.tMs - a.tMs > maxGapMs) return null;
  if (b.tMs === a.tMs) return a.v;
  return a.v + ((tMs - a.tMs) / (b.tMs - a.tMs)) * (b.v - a.v);
}

/**
 * Boxcar-averages a storm surge series over one M2 tidal period (12.4206h)
 * to remove 0.1-ft quantization steps and residual tidal leakage from NOAA ETSS tables.
 */
export function smoothSubtidalSeries(samples: TimeValueSample[]): Array<{ tMs: number; v: number }> {
  // Reject missing value sentinels (e.g. 99.90) and unphysical surge values
  const sorted = toSortedMsSeries(samples).filter(p => Number.isFinite(p.v) && Math.abs(p.v) < 50);
  if (!sorted.length) return [];
  return sorted.map(pt => {
    let sum = 0;
    let count = 0;
    for (const s of sorted) {
      if (Math.abs(s.tMs - pt.tMs) <= HALF_M2_MS) {
        sum += s.v;
        count++;
      }
    }
    return { tMs: pt.tMs, v: count > 0 ? sum / count : pt.v };
  });
}

/**
 * Asymmetric hydraulic RC retention filter for back-barrier lagoons connected through constricted inlets.
 * Models faster inflow conveyance (fillTauHours) during rising ocean surge and slower ebb drainage
 * (drainTauHours) when open-ocean surge drops rapidly after onshore winds relax or flip offshore.
 */
export function applyHydraulicRetention(
  series: Array<{ tMs: number; v: number }>,
  fillTauHours = 0,
  drainTauHours = 0
): Array<{ tMs: number; v: number }> {
  const valid = (series || []).filter(p => p && Number.isFinite(p.tMs) && Number.isFinite(p.v));
  if (!valid.length) return [];
  const tauIn = Number.isFinite(fillTauHours) ? Math.max(0, fillTauHours) : 0;
  const tauOut = Number.isFinite(drainTauHours) ? Math.max(0, drainTauHours) : 0;
  if (tauIn <= 0.05 && tauOut <= 0.05) {
    return valid.map(p => ({ tMs: p.tMs, v: p.v }));
  }

  const out: Array<{ tMs: number; v: number }> = [];
  let state = valid[0].v;
  let prevMs = valid[0].tMs;
  for (let i = 0; i < valid.length; i++) {
    const pt = valid[i];
    const dtHours = Math.max(0, (pt.tMs - prevMs) / 3600_000);
    if (i > 0 && dtHours > 0) {
      const tau = pt.v >= state ? tauIn : tauOut;
      if (tau <= 0.05) {
        state = pt.v;
      } else {
        state = state + (1 - Math.exp(-dtHours / tau)) * (pt.v - state);
      }
    }
    out.push({ tMs: pt.tMs, v: state });
    prevMs = pt.tMs;
  }
  return out;
}

/**
 * Fits 48-hour M2 (12.4206h) + S1 (24h) + M4 (6.2103h) estuarine harmonics.
 */
export function fitBasinHarmonics(
  residualHistory: TimeValueSample[],
  originMs: number,
  options: { lookbackHours?: number; includeM4?: boolean; maxClampFt?: number } = {}
): {
  subtidalMean: number;
  sOrigin: number;
  anchorObs: number;
  evalHarmonic: (tMs: number) => number;
} {
  const lookbackHours = options.lookbackHours ?? 48;
  const includeM4 = options.includeM4 ?? true;
  const maxClampFt = options.maxClampFt ?? 1.5;

  const sorted = toSortedMsSeries(residualHistory).filter(p => p.tMs <= originMs + 60_000);
  const fallback = sorted.length ? sorted[sorted.length - 1].v : 0.5;
  if (sorted.length < 12 || !Number.isFinite(originMs)) {
    return {
      subtidalMean: fallback,
      sOrigin: fallback,
      anchorObs: fallback,
      evalHarmonic: () => 0,
    };
  }

  const windowStart = originMs - lookbackHours * 3600_000;
  const recent = sorted.filter(p => p.tMs >= windowStart);
  const pts = recent.length >= 12 ? recent : sorted.slice(-Math.min(sorted.length, 96));
  const useM4 = includeM4 && pts.length >= 16;
  const count = useM4 ? 8 : 6;
  const mat = Array.from({ length: count }, () => Array(count + 1).fill(0));

  const cols = (tMs: number) => {
    const h = (tMs - originMs) / 3600_000;
    const r = [
      1,
      h / 72,
      Math.sin((2 * Math.PI * h) / 12.4206),
      Math.cos((2 * Math.PI * h) / 12.4206),
      Math.sin((2 * Math.PI * h) / 24),
      Math.cos((2 * Math.PI * h) / 24),
    ];
    if (useM4) {
      r.push(Math.sin((2 * Math.PI * h) / 6.2103), Math.cos((2 * Math.PI * h) / 6.2103));
    }
    return r;
  };

  for (const pt of pts) {
    const x = cols(pt.tMs);
    for (let i = 0; i < count; i++) {
      for (let j = 0; j < count; j++) mat[i][j] += x[i] * x[j];
      mat[i][count] += x[i] * pt.v;
    }
  }
  mat[1][1] += 5.0;
  for (let i = 2; i < count; i++) mat[i][i] += i >= 6 ? 0.5 : 0.05;

  for (let col = 0; col < count; col++) {
    let piv = col;
    for (let row = col + 1; row < count; row++) {
      if (Math.abs(mat[row][col]) > Math.abs(mat[piv][col])) piv = row;
    }
    [mat[piv], mat[col]] = [mat[col], mat[piv]];
    const div = mat[col][col];
    if (Math.abs(div) < 1e-10) {
      return { subtidalMean: fallback, sOrigin: fallback, anchorObs: fallback, evalHarmonic: () => 0 };
    }
    for (let j = col; j <= count; j++) mat[col][j] /= div;
    for (let row = 0; row < count; row++) {
      if (row === col) continue;
      const sc = mat[row][col];
      for (let j = col; j <= count; j++) mat[row][j] -= sc * mat[col][j];
    }
  }

  const coeffs = mat.map(r => r[count]);
  if (!coeffs.every(Number.isFinite)) {
    return { subtidalMean: fallback, sOrigin: fallback, anchorObs: fallback, evalHarmonic: () => 0 };
  }

  const evalHarmonic = (tMs: number) => {
    if (!Number.isFinite(tMs)) return 0;
    const h = (tMs - originMs) / 3600_000;
    let raw =
      coeffs[2] * Math.sin((2 * Math.PI * h) / 12.4206) +
      coeffs[3] * Math.cos((2 * Math.PI * h) / 12.4206) +
      coeffs[4] * Math.sin((2 * Math.PI * h) / 24) +
      coeffs[5] * Math.cos((2 * Math.PI * h) / 24);
    if (useM4 && coeffs.length >= 8) {
      raw +=
        coeffs[6] * Math.sin((2 * Math.PI * h) / 6.2103) +
        coeffs[7] * Math.cos((2 * Math.PI * h) / 6.2103);
    }
    return Math.max(-maxClampFt, Math.min(maxClampFt, raw));
  };

  const anchorObs = pts[pts.length - 1].v;
  const hOrigin = evalHarmonic(originMs);
  return {
    subtidalMean: coeffs[0],
    sOrigin: anchorObs - hOrigin,
    anchorObs,
    evalHarmonic,
  };
}

export interface SynthesizeOperationalForecastInput {
  spec?: BasinPhysicsSpec;
  issuedAt: Date | string | number;
  /** Recent 48h+ observed gauge-minus-tide residual series */
  recentResidual: TimeValueSample[];
  /** Future (and recent) phase-aligned astronomical tide predictions across the full 21-day horizon */
  tide: TimeValueSample[];
  /** Primary regional NOAA ETSS storm surge guidance (e.g. Wrightsville Beach ncwrit) */
  oceanEtss?: TimeValueSample[];
  /** Secondary river-mouth NOAA ETSS surge guidance (e.g. Wilmington Cape Fear River ncwilm) */
  riverEtss?: TimeValueSample[];
  /** Upstream USGS river discharge (ft^3/s) observations (e.g. Lock #1 02105769) */
  usgsDischargeCfs?: TimeValueSample[];
  /** Upstream USGS river stage height (ft) observations (e.g. Lock #1 gage height) */
  usgsStageFt?: TimeValueSample[];
  /** Past + future hourly weather telemetry (windSpeedMph, windDirectionDeg, pressureHpa, precipIn) */
  weather?: BasinWeatherSample[];
  /** Optional recent (last 4-6h) live open-ocean observed-minus-astro surge from an upstream NOAA gauge (e.g. Wrightsville 8658163) */
  upstreamOceanResidual?: TimeValueSample[];
  /** Optional de-harmonized subtidal AI predictions from TimesFM-3 (30-min or hourly steps) */
  timesFmSubtidal?: TimeValueSample[];
  /** Optional TimesFM quantile half-spreads (uncertainty ft) */
  timesFmSpread?: TimeValueSample[];
}

export interface UpstreamOceanWaveSummary {
  /** Causal 30-min trailing mean open-ocean surge at origin (ft) */
  latestFt: number;
  /** Bounded 2-hour incoming open-ocean surge ramp [latest - 2h prior], clamped to [-0.6, +1.0] ft */
  delta2hFt: number;
}

/**
 * Extracts the causal 2-hour incoming open-ocean surge wave ramp from an upstream NOAA gauge
 * (e.g. Wrightsville Beach 8658163, ~60 minutes upstream of Carolina Beach Yacht Basin).
 * Uses 30-minute trailing windows to filter 6-minute wave chop with zero future lookahead
 * and returns null if telemetry is missing, stale (>45 min old), or lacks a 2-hour prior baseline.
 */
export function computeUpstreamOceanWaveDelta(
  samples: TimeValueSample[],
  originMs: number
): UpstreamOceanWaveSummary | null {
  if (!Number.isFinite(originMs) || !samples || !samples.length) return null;
  const sorted = toSortedMsSeries(samples).filter(
    p => p.tMs <= originMs + 60_000 && Math.abs(p.v) < 25
  );
  if (sorted.length < 2) return null;

  const newest = sorted[sorted.length - 1];
  if (originMs - newest.tMs > 45 * 60_000) return null;

  const trailingMeanInWindow = (endMs: number, winMs: number): number | null => {
    let sum = 0;
    let count = 0;
    for (const p of sorted) {
      if (p.tMs >= endMs - winMs && p.tMs <= endMs + 60_000) {
        sum += p.v;
        count++;
      }
    }
    return count > 0 ? sum / count : null;
  };

  const latestFt = trailingMeanInWindow(originMs, 30 * 60_000) ?? newest.v;
  const twoHoursAgoMs = originMs - 2 * 3600_000;
  const priorFt =
    trailingMeanInWindow(twoHoursAgoMs, 30 * 60_000) ??
    linearInterpMs(sorted, twoHoursAgoMs, 45 * 60_000);
  if (priorFt === null || !Number.isFinite(priorFt)) return null;

  const rawDelta = latestFt - priorFt;
  const delta2hFt = Math.max(-0.6, Math.min(1.0, rawDelta));
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return { latestFt: r3(latestFt), delta2hFt: r3(delta2hFt) };
}

/**
 * Synthesizes a single authoritative, physically consistent operational forecast across the full
 * astronomical tide horizon (up to 21 days) with lossless per-point physical driver attribution.
 */
export function synthesizeOperationalForecast(
  input: SynthesizeOperationalForecastInput
): SynthesizedForecastPoint[] {
  const spec = input.spec ?? CAROLINA_BEACH_BASIN_SPEC;
  const originMs = new Date(input.issuedAt).getTime();
  if (!Number.isFinite(originMs)) return [];

  const sortedTide = toSortedMsSeries(input.tide).filter(p => p.tMs >= originMs);
  if (!sortedTide.length) return [];

  // 1. Decompose 48h observed residual into subtidal baseline + M2/S1/M4 estuarine harmonics
  const harmonics = fitBasinHarmonics(input.recentResidual, originMs, spec.harmonics);

  // 2. Smooth discrete 0.1-ft NOAA ETSS ocean & river surge curves over 12.42h M2 period,
  //    then apply optional asymmetric back-barrier inlet hydraulic retention to ocean surge.
  const oceanSubRaw = smoothSubtidalSeries(input.oceanEtss ?? []);
  const oceanSub = applyHydraulicRetention(oceanSubRaw, spec.inletFillTauHours ?? 0, spec.inletDrainTauHours ?? 0);
  const riverSub = smoothSubtidalSeries(input.riverEtss ?? []);
  const tfmSub = toSortedMsSeries(input.timesFmSubtidal ?? []);
  const tfmSpread = toSortedMsSeries(input.timesFmSpread ?? []);
  const usgsQ = toSortedMsSeries(input.usgsDischargeCfs ?? []);
  const usgsStage = toSortedMsSeries(input.usgsStageFt ?? []);

  const oceanAtOrigin =
    linearInterpMs(oceanSub, originMs, 6 * 3600_000) ??
    (oceanSub.length && Math.abs(oceanSub[0].tMs - originMs) <= 6 * 3600_000 ? oceanSub[0].v : null);
  const oceanRawAtOrigin =
    linearInterpMs(oceanSubRaw, originMs, 6 * 3600_000) ??
    (oceanSubRaw.length && Math.abs(oceanSubRaw[0].tMs - originMs) <= 6 * 3600_000 ? oceanSubRaw[0].v : null);
  const riverAtOrigin =
    linearInterpMs(riverSub, originMs, 6 * 3600_000) ??
    (riverSub.length && Math.abs(riverSub[0].tMs - originMs) <= 6 * 3600_000 ? riverSub[0].v : null);

  // Continuity-preserving effective estuarine harmonic evaluator:
  // Only damps/clamps negative (high-tide) harmonic excursions when positive surge deepens the inlet,
  // preserving positive perched low-tide harmonics and guaranteeing exact t=0 anchor continuity.
  const negSurgeDampFt = spec.harmonics.negativeSurgeDampFt ?? 0;
  const minHarmonicClampFt = spec.harmonics.minClampFt;
  const evalEffectiveHarmonic = (tMs: number, positiveSurgeFt: number): number => {
    let h = harmonics.evalHarmonic(tMs);
    if (h < 0 && negSurgeDampFt > 0 && positiveSurgeFt > 0) {
      h = h * Math.exp(-positiveSurgeFt / negSurgeDampFt);
    }
    if (typeof minHarmonicClampFt === 'number' && Number.isFinite(minHarmonicClampFt)) {
      h = Math.max(minHarmonicClampFt, h);
    }
    return h;
  };
  let sOriginEff = harmonics.sOrigin;
  for (let iter = 0; iter < 3; iter++) {
    sOriginEff = harmonics.anchorObs - evalEffectiveHarmonic(originMs, Math.max(0, sOriginEff));
  }
  const hasCalmOceanOffset = typeof spec.calmOceanOffsetFt === 'number' && Number.isFinite(spec.calmOceanOffsetFt);
  const calmOceanOffsetFt = hasCalmOceanOffset ? (spec.calmOceanOffsetFt as number) : 0;
  const originBiasDecayHours = Math.max(1, spec.originBiasDecayHours ?? 36);

  // Latest known USGS excess discharge (decays gently over 72h in future when river forecast isn't issued)
  const latestQ = usgsQ.length ? usgsQ[usgsQ.length - 1].v : spec.usgsBaseflowCfs;
  const latestStage = usgsStage.length ? usgsStage[usgsStage.length - 1].v : null;
  // Hydraulic head slope: Lock #1 normal pool is ~10.0 ft; stage above 10.0 ft creates extra gravity head across Snow's Cut
  const stageHeadFt = latestStage !== null && latestStage > 10.0 ? Math.min(1.5, (latestStage - 10.0) * 0.08) : 0;

  // 3. Pre-index weather onto sorted ms array for trailing 6h wind-stress & rain integration
  const sortedWeather = (input.weather ?? [])
    .map(w => ({
      tMs: new Date(w.t).getTime(),
      wSpd: typeof w.windSpeedMph === 'number' && Number.isFinite(w.windSpeedMph) ? Math.max(0, w.windSpeedMph) : undefined,
      wDir: typeof w.windDirectionDeg === 'number' && Number.isFinite(w.windDirectionDeg) ? w.windDirectionDeg : undefined,
      wGust: typeof w.windGustMph === 'number' && Number.isFinite(w.windGustMph) ? Math.max(0, w.windGustMph) : undefined,
      press: typeof w.pressureHpa === 'number' && Number.isFinite(w.pressureHpa) ? w.pressureHpa : undefined,
      precip: typeof w.precipIn === 'number' && Number.isFinite(w.precipIn) ? Math.max(0, w.precipIn) : 0,
    }))
    .filter(w => Number.isFinite(w.tMs))
    .sort((a, b) => a.tMs - b.tMs);

  const directOnshoreBearing = spec.directOnshoreBearingDeg;
  const localDirectOnshoreWeight = spec.localDirectOnshoreWindWeightFt ?? 0;
  const suppressNegAxialWhenOnshore = Boolean(spec.suppressNegativeAxialWhenOnshore);
  const useDeltaDriverForcing = Boolean(spec.useDeltaDriverForcing);
  const upstreamWaveGain =
    typeof spec.upstreamWaveGain === 'number' && Number.isFinite(spec.upstreamWaveGain)
      ? Math.max(0, spec.upstreamWaveGain)
      : 0;
  const upstreamArrivalTauH = Math.max(0.25, spec.upstreamWaveArrivalTauHours ?? 0.8);
  const upstreamDecayTauH = Math.max(0.5, spec.upstreamWaveDecayTauHours ?? 3.75);
  const upstreamWave =
    upstreamWaveGain > 0
      ? computeUpstreamOceanWaveDelta(input.upstreamOceanResidual ?? [], originMs)
      : null;

  const directOnshoreStress = (wSpd: number, wDir: number, bearing: number): number => {
    // Focused ±60° onshore lobe: cos(d - bearing) > 0.5 (active 070°-190° for 130° SE, strictly 0 at 205° SSW blowout)
    const cosProj = Math.cos((wDir - bearing) * DEG_TO_RAD);
    if (cosProj <= 0.5) return 0;
    const lobe = (cosProj - 0.5) / 0.5; // 0 at ±60°, 1.0 dead-onshore
    const mag = Math.abs(directionalWindStress(wSpd, bearing, bearing));
    return Math.min(4.5, mag * lobe);
  };

  const weatherWindowStats = (targetMs: number) => {
    if (!sortedWeather.length) {
      return {
        tauAxial: 0,
        tauOnshore: 0,
        tauDirectOnshorePos: 0,
        invBaro10: 0,
        rain6h: 0,
        nearest: null as (typeof sortedWeather)[0] | null,
      };
    }
    const winStart = targetMs - 6 * 3600_000;
    let sumAxial = 0;
    let sumOnshore = 0;
    let sumDirectOnshorePos = 0;
    let sumBaro = 0;
    let wCount = 0;
    let rain6h = 0;
    let nearest: (typeof sortedWeather)[0] | null = null;
    let nearestDist = Infinity;

    for (const w of sortedWeather) {
      const dist = Math.abs(w.tMs - targetMs);
      if (dist < nearestDist && dist <= 3 * 3600_000) {
        nearestDist = dist;
        nearest = w;
      }
      if (w.tMs >= winStart && w.tMs <= targetMs + 1800_000) {
        if (w.wSpd !== undefined && w.wDir !== undefined) {
          sumAxial += directionalWindStress(w.wSpd, w.wDir, spec.axialFetchBearingDeg);
          sumOnshore += directionalWindStress(w.wSpd, w.wDir, spec.onshoreEkmanBearingDeg);
          if (typeof directOnshoreBearing === 'number' && Number.isFinite(directOnshoreBearing)) {
            sumDirectOnshorePos += directOnshoreStress(w.wSpd, w.wDir, directOnshoreBearing);
          }
          wCount++;
        }
        if (w.press !== undefined) {
          sumBaro += (1013.25 - w.press) / 10;
        }
        rain6h += w.precip;
      }
    }
    if (wCount === 0 && nearest && nearest.wSpd !== undefined && nearest.wDir !== undefined) {
      sumAxial = directionalWindStress(nearest.wSpd, nearest.wDir, spec.axialFetchBearingDeg);
      sumOnshore = directionalWindStress(nearest.wSpd, nearest.wDir, spec.onshoreEkmanBearingDeg);
      if (typeof directOnshoreBearing === 'number' && Number.isFinite(directOnshoreBearing)) {
        sumDirectOnshorePos = directOnshoreStress(nearest.wSpd, nearest.wDir, directOnshoreBearing);
      }
      sumBaro = nearest.press !== undefined ? (1013.25 - nearest.press) / 10 : 0;
      wCount = 1;
    }
    return {
      tauAxial: wCount > 0 ? sumAxial / wCount : 0,
      tauOnshore: wCount > 0 ? sumOnshore / wCount : 0,
      tauDirectOnshorePos: wCount > 0 ? sumDirectOnshorePos / wCount : 0,
      invBaro10: wCount > 0 ? sumBaro / wCount : 0,
      rain6h: Math.min(8, rain6h),
      nearest,
    };
  };

  const calcRegimeAWindFt = (w: { tauAxial: number; tauDirectOnshorePos: number }) => {
    const effectiveAxial =
      suppressNegAxialWhenOnshore && w.tauDirectOnshorePos > 0.1 ? Math.max(0, w.tauAxial) : w.tauAxial;
    return spec.localAxialWindWeightFt * effectiveAxial + localDirectOnshoreWeight * w.tauDirectOnshorePos;
  };

  const originWeather = weatherWindowStats(originMs);
  const originRiverHeadDelta =
    riverAtOrigin !== null && oceanRawAtOrigin !== null
      ? Math.max(-0.6, Math.min(2.5, riverAtOrigin - oceanRawAtOrigin))
      : 0;
  const originLagQ = linearInterpMs(usgsQ, originMs - spec.usgsTravelLagHours * 3600_000, 12 * 3600_000) ?? latestQ;
  const originQExcess10k = Math.max(0, (originLagQ - spec.usgsBaseflowCfs) / 10_000);
  const originRiverFt =
    spec.riverHeadCouplingWeight * Math.max(-0.6, Math.min(2.5, originRiverHeadDelta + stageHeadFt)) +
    spec.usgsExcessFlowWeightFtPer10kCfs * originQExcess10k;
  const originWindFt = calcRegimeAWindFt(originWeather);
  const originRainFt = spec.rainfallRunoffWeightFtPerInch6h * originWeather.rain6h;
  const originModeledDriversFt = originRiverFt + originWindFt + originRainFt;
  const clampedOriginBias =
    oceanAtOrigin !== null
      ? Math.max(-0.8, Math.min(1.2, sOriginEff - (oceanAtOrigin + originModeledDriversFt)))
      : 0;
  const oceanMaxMs = oceanSub.length ? oceanSub[oceanSub.length - 1].tMs : -Infinity;
  const weatherMaxMs = sortedWeather.length ? sortedWeather[sortedWeather.length - 1].tMs : -Infinity;

  const out: SynthesizedForecastPoint[] = [];

  for (const tp of sortedTide) {
    const tMs = tp.tMs;
    const dtHours = Math.max(0, (tMs - originMs) / 3600_000);
    const alpha = Math.exp(-dtHours / 12); // 12h anchor continuity relaxation

    const wStats = weatherWindowStats(tMs);

    // Upstream USGS discharge with travel lag (relaxes toward baseflow over 96h into future)
    const laggedMs = tMs - spec.usgsTravelLagHours * 3600_000;
    const histLagQ = linearInterpMs(usgsQ, laggedMs, 12 * 3600_000);
    const futureDecay = Math.exp(-Math.max(0, (laggedMs - originMs) / 3600_000) / 96);
    const effectiveQ = histLagQ !== null ? histLagQ : spec.usgsBaseflowCfs + (latestQ - spec.usgsBaseflowCfs) * futureDecay;
    const qExcess10k = Math.max(0, (effectiveQ - spec.usgsBaseflowCfs) / 10_000);

    const oceanVal = linearInterpMs(oceanSub, tMs, 3 * 3600_000);
    const oceanRawVal = linearInterpMs(oceanSubRaw, tMs, 3 * 3600_000) ?? oceanVal;
    const riverVal = linearInterpMs(riverSub, tMs, 3 * 3600_000);
    const tfmVal = linearInterpMs(tfmSub, tMs, 2 * 3600_000);

    let oceanComponentFt: number;
    let windComponentFt: number;
    let riverComponentFt: number;
    let rainComponentFt: number;

    if (oceanVal !== null && oceanAtOrigin !== null) {
      // REGIME A (0 - 102h): NOAA Hydrodynamic Ocean ETSS + Cape Fear River ETSS/USGS Head + N/NE Basin Trapping + Rain
      const oceanDelta = oceanVal - oceanAtOrigin;
      const baseRiverHead =
        riverVal !== null && oceanRawVal !== null
          ? Math.max(-0.6, Math.min(2.5, riverVal - oceanRawVal))
          : originRiverHeadDelta * Math.exp(-dtHours / 48);
      const riverHeadDelta = Math.max(-0.6, Math.min(2.5, baseRiverHead + stageHeadFt * Math.exp(-dtHours / 36)));
      const rawRiverFt =
        spec.riverHeadCouplingWeight * riverHeadDelta + spec.usgsExcessFlowWeightFtPer10kCfs * qExcess10k;
      const rawWindFt = calcRegimeAWindFt(wStats);
      const rawRainFt = spec.rainfallRunoffWeightFtPerInch6h * wStats.rain6h;

      // Delta-forcing passes incoming 3h-6h storm ramps (raw(t) - raw(0)) through immediately
      // while still relaxing the origin baseline smoothly via raw(0) * (1 - alpha) so t=0 stays exact.
      const dRiver = useDeltaDriverForcing
        ? (rawRiverFt - originRiverFt) + originRiverFt * (1 - alpha)
        : rawRiverFt * (1 - alpha);
      const dWind = useDeltaDriverForcing
        ? (rawWindFt - originWindFt) + originWindFt * (1 - alpha)
        : rawWindFt * (1 - alpha);
      const dRain = useDeltaDriverForcing
        ? (rawRainFt - originRainFt) + originRainFt * (1 - alpha)
        : rawRainFt * (1 - alpha);

      // Operational TimesFM-3 Subtidal Foundation Model:
      // Smooth Gaussian divergence taper prevents vertical step cliffs during rapid storm surge
      // onset while retaining ~45% AI weight during calm/normal conditions (small divergence).
      // As NOAA ETSS signals a rapid storm surge diverging from the past 48h baseline, TimesFM
      // weight decays smoothly via w = 0.45 * exp(-(diff / 0.75)^2), handing authority to physical
      // storm-surge guidance without discontinuities.
      const baseOceanTarget = hasCalmOceanOffset
        ? oceanVal + calmOceanOffsetFt + (clampedOriginBias - calmOceanOffsetFt) * Math.exp(-dtHours / originBiasDecayHours)
        : harmonics.subtidalMean + oceanDelta;
      const tfmWeight =
        tfmVal !== null && Number.isFinite(tfmVal)
          ? 0.45 * Math.exp(-Math.pow((tfmVal - baseOceanTarget) / 0.75, 2))
          : 0;
      const blendedOceanTarget =
        tfmWeight > 0.001 && tfmVal !== null
          ? (1 - tfmWeight) * baseOceanTarget + tfmWeight * tfmVal
          : baseOceanTarget;

      const upstreamWaveFt =
        upstreamWave !== null && dtHours > 0
          ? upstreamWaveGain *
            upstreamWave.delta2hFt *
            (1 - Math.exp(-dtHours / upstreamArrivalTauH)) *
            Math.exp(-dtHours / upstreamDecayTauH)
          : 0;

      oceanComponentFt = blendedOceanTarget + (sOriginEff - blendedOceanTarget) * alpha + upstreamWaveFt;
      windComponentFt = dWind;
      riverComponentFt = dRiver;
      rainComponentFt = dRain;
    } else if (tMs <= weatherMaxMs && sortedWeather.length > 0) {
      // REGIME B (Days 5 - 16, Beyond 102h ETSS): Directional N/NE Wind-Fetch + ENE Ekman + Barometer + River + Rain
      const hoursPastEtss = oceanMaxMs > originMs ? Math.max(0, (tMs - oceanMaxMs) / 3600_000) : dtHours;
      const bridgeWeight = Math.min(1, hoursPastEtss / 12);

      // Continuity anchor from end of ETSS if ETSS existed
      let etssEndLevel = harmonics.subtidalMean;
      if (oceanSub.length && oceanAtOrigin !== null) {
        const lastOcean = oceanSub[oceanSub.length - 1];
        const endDtHours = Math.max(0, (lastOcean.tMs - originMs) / 3600_000);
        const regimeAEndTarget = hasCalmOceanOffset
          ? lastOcean.v +
          calmOceanOffsetFt +
          (clampedOriginBias - calmOceanOffsetFt) * Math.exp(-endDtHours / originBiasDecayHours)
          : harmonics.subtidalMean + (lastOcean.v - oceanAtOrigin);
        etssEndLevel = harmonics.subtidalMean + (regimeAEndTarget - harmonics.subtidalMean) * Math.exp(-hoursPastEtss / 48);
      }

      const weatherWindDelta =
        spec.extendedAxialWindWeightFt * (wStats.tauAxial - originWeather.tauAxial * 0.3) +
        spec.extendedOnshoreWindWeightFt * (wStats.tauOnshore - originWeather.tauOnshore * 0.3) +
        spec.inverseBarometerWeightFtPer10Hpa * wStats.invBaro10;
      // Damp weather-driven surge amplitude slightly at ultra-long leads (>10 days) for forecast skill realism
      const leadDamp = Math.exp(-Math.max(0, dtHours - 120) / 240);

      oceanComponentFt = etssEndLevel + (sOriginEff - etssEndLevel) * alpha;
      windComponentFt = Math.max(-1.2, Math.min(2.2, weatherWindDelta * leadDamp * bridgeWeight)) * (1 - alpha);
      riverComponentFt = (spec.usgsExcessFlowWeightFtPer10kCfs * qExcess10k) * (1 - alpha);
      rainComponentFt = (spec.rainfallRunoffWeightFtPerInch6h * wStats.rain6h * leadDamp) * (1 - alpha);
    } else {
      // REGIME C (Days 16 - 21, Astronomical Tide + Estuarine Harmonics + Seasonal Subtidal Baseline)
      oceanComponentFt = harmonics.subtidalMean + (sOriginEff - harmonics.subtidalMean) * alpha;
      windComponentFt = 0;
      riverComponentFt = 0;
      rainComponentFt = 0;
    }

    const r3 = (x: number) => Math.round(x * 1000) / 1000;
    // Strictly clamp each physical driver component to plausible coastal dynamics
    const dOcean = r3(Math.max(-5.0, Math.min(15.0, oceanComponentFt)));
    const dWind = r3(Math.max(-2.5, Math.min(4.5, windComponentFt)));
    const dRiver = r3(Math.max(-1.5, Math.min(4.0, riverComponentFt)));
    const dRain = r3(Math.max(0, Math.min(2.5, rainComponentFt)));
    const positiveSubtidalSurgeFt = Math.max(0, dOcean + dWind + dRiver);
    const dHarm = r3(evalEffectiveHarmonic(tMs, positiveSubtidalSurgeFt));

    // Lossless driver sum: residualFt equals the exact sum of the 5 physical drivers,
    // physically bounded within [-5.0, 15.0] ft MLLW surge anomaly
    const residualFt = r3(Math.max(-5.0, Math.min(15.0, dOcean + dWind + dRiver + dRain + dHarm)));

    // Shallow-Water Wave Celerity Tide-Surge Phase Coupling (enabled only for sites with non-zero rate)
    const phaseAdvanceRateMinPerFt = spec.shallowWaterPhaseAdvanceMinPerFt ?? 0;
    const advanceMinutes = Math.min(25, positiveSubtidalSurgeFt * phaseAdvanceRateMinPerFt) * (1 - alpha);
    const advanceMs = advanceMinutes * 60_000;

    let adjustedTide = tp.v;
    if (advanceMs > 30_000) {
      const shifted = linearInterpMs(sortedTide, tMs + advanceMs, 3 * 3600_000);
      if (shifted !== null && Number.isFinite(shifted)) {
        adjustedTide = shifted;
      }
    }

    const tideFt = r3(adjustedTide);
    const totalFt = r3(Math.max(-2.0, Math.min(22.0, tideFt + residualFt)));

    // Calibrated uncertainty growth with lead time + mesoscale storm-regime widening
    // (widens P10-P90 envelope during strong onshore gales, rapid low pressure, or heavy rain while leaving calm days untouched)
    const rawSpread = linearInterpMs(tfmSpread, tMs, 3 * 3600_000);
    const baseSpread =
      rawSpread !== null && rawSpread > 0.15
        ? Math.min(1.25, Math.max(0.22, rawSpread))
        : Math.min(1.25, 0.22 + 0.0035 * dtHours);
    const stormUncertaintyFt =
      Math.min(
        0.55,
        0.18 * Math.max(0, wStats.tauDirectOnshorePos - 0.35) +
          0.08 * Math.max(0, wStats.invBaro10 - 0.3) +
          0.06 * Math.max(0, wStats.rain6h - 0.4)
      ) *
      (1 - alpha);
    const spread = Math.min(1.45, baseSpread + stormUncertaintyFt);

    out.push({
      t: new Date(tMs).toISOString(),
      totalFt,
      tideFt,
      residualFt,
      ...(oceanRawVal !== null ? { noaaSurgeFt: r3(oceanRawVal) } : {}),
      ...(riverVal !== null ? { riverSurgeFt: r3(riverVal) } : {}),
      lowerFt: r3(totalFt - spread),
      upperFt: r3(totalFt + spread),
      ...(wStats.nearest?.wSpd !== undefined ? { windSpeedMph: Math.round(wStats.nearest.wSpd * 10) / 10 } : {}),
      ...(wStats.nearest?.wDir !== undefined ? { windDirectionDeg: Math.round(wStats.nearest.wDir) } : {}),
      ...(wStats.nearest?.wGust !== undefined ? { windGustMph: Math.round(wStats.nearest.wGust * 10) / 10 } : {}),
      ...(wStats.nearest?.press !== undefined ? { pressureHpa: Math.round(wStats.nearest.press * 10) / 10 } : {}),
      ...(wStats.nearest ? { precipIn: Math.round(wStats.nearest.precip * 100) / 100 } : {}),
      drivers: {
        oceanSurgeFt: dOcean,
        windSetupFt: dWind,
        riverFlowFt: dRiver,
        rainfallRunoffFt: dRain,
        estuarineHarmonicFt: dHarm,
      },
    });
  }

  return out;
}

