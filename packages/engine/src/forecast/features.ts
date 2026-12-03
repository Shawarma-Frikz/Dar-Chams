/**
 * Versioned causal preprocessing vectors for PV and household load ONNX models
 * (`FR-FCT-03`, `FR-FCT-04`). Uses only inputs available at forecast issue time or
 * meteorological forecasts for the target timestamp — never future simulation truth.
 */
import type { Site } from '../config/scenario.ts';
import { estimateClearSkyIrradiance } from '../solar/pv-output.ts';
import { solarPositionAt } from '../solar/solar.ts';
import type { Instant } from '../time/instant.ts';
import { zonedParts } from '../time/zone.ts';

export const PV_PREPROCESSING_VERSION = 'pv-features-v1';
export const LOAD_PREPROCESSING_VERSION = 'load-features-v1';

export const PV_FEATURE_NAMES = [
  'horizon_hours',
  'solar_elevation_deg',
  'sin_solar_elevation',
  'forecast_ghi_wm2',
  'forecast_dni_wm2',
  'forecast_dhi_wm2',
  'forecast_temp_c',
  'clear_sky_ghi_wm2',
  'installed_dc_kwp',
  'pv_lag0_w',
  'pv_lag1h_w',
  'hour_sin',
  'hour_cos',
] as const;

export const LOAD_FEATURE_NAMES = [
  'horizon_hours',
  'hour_sin',
  'hour_cos',
  'is_weekend',
  'forecast_temp_c',
  'load_lag0_w',
  'load_lag1h_w',
  'load_lag24h_w',
  'load_same_hour_hist_mean_w',
  'daily_mean_load_w',
] as const;

export interface FeatureBound {
  readonly min: number;
  readonly max: number;
}

export const PV_FEATURE_BOUNDS: Readonly<Record<(typeof PV_FEATURE_NAMES)[number], FeatureBound>> =
  {
    horizon_hours: { min: 1, max: 24 },
    solar_elevation_deg: { min: -90, max: 90 },
    sin_solar_elevation: { min: -1, max: 1 },
    forecast_ghi_wm2: { min: 0, max: 1400 },
    forecast_dni_wm2: { min: 0, max: 1200 },
    forecast_dhi_wm2: { min: 0, max: 1000 },
    forecast_temp_c: { min: -20, max: 60 },
    clear_sky_ghi_wm2: { min: 0, max: 1300 },
    installed_dc_kwp: { min: 0.1, max: 100 },
    pv_lag0_w: { min: 0, max: 100_000 },
    pv_lag1h_w: { min: 0, max: 100_000 },
    hour_sin: { min: -1, max: 1 },
    hour_cos: { min: -1, max: 1 },
  };

export const LOAD_FEATURE_BOUNDS: Readonly<
  Record<(typeof LOAD_FEATURE_NAMES)[number], FeatureBound>
> = {
  horizon_hours: { min: 1, max: 24 },
  hour_sin: { min: -1, max: 1 },
  hour_cos: { min: -1, max: 1 },
  is_weekend: { min: 0, max: 1 },
  forecast_temp_c: { min: -20, max: 60 },
  load_lag0_w: { min: 0, max: 50_000 },
  load_lag1h_w: { min: 0, max: 50_000 },
  load_lag24h_w: { min: 0, max: 50_000 },
  load_same_hour_hist_mean_w: { min: 0, max: 50_000 },
  daily_mean_load_w: { min: 0, max: 50_000 },
};

export interface PvFeatureInput {
  readonly horizonHours: number;
  readonly targetInstant: Instant;
  readonly site: Site;
  readonly forecastGhiWm2: number;
  readonly forecastDniWm2: number;
  readonly forecastDhiWm2: number;
  readonly forecastTempC: number;
  readonly installedDcKwp: number;
  readonly pvLag0W: number;
  readonly pvLag1hW: number;
}

/** Builds one 13-element Float32-ready causal PV feature vector matching Python training. */
export function buildPvFeatureVector(input: PvFeatureInput): readonly number[] {
  const solar = solarPositionAt(input.targetInstant, input.site);
  const sinEl = Math.sin((solar.elevation_deg * Math.PI) / 180);
  const clearSkyGhi = estimateClearSkyIrradiance(solar.elevation_deg).globalHorizontalIrradianceWm2;
  const parts = zonedParts(input.targetInstant, input.site.timezone);
  const hourAngle = ((parts.hour + parts.minute / 60) / 24) * 2 * Math.PI;
  return [
    input.horizonHours,
    solar.elevation_deg,
    sinEl,
    input.forecastGhiWm2,
    input.forecastDniWm2,
    input.forecastDhiWm2,
    input.forecastTempC,
    clearSkyGhi,
    input.installedDcKwp,
    input.pvLag0W,
    input.pvLag1hW,
    Math.sin(hourAngle),
    Math.cos(hourAngle),
  ];
}

export interface LoadFeatureInput {
  readonly horizonHours: number;
  readonly targetInstant: Instant;
  readonly timezone: string;
  readonly forecastTempC: number;
  readonly loadLag0W: number;
  readonly loadLag1hW: number;
  readonly loadLag24hW: number;
  readonly loadSameHourHistMeanW: number;
  readonly dailyMeanLoadW: number;
}

function isWeekendDay(instant: Instant, timezone: string): number {
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
  }).format(new Date(instant));
  return weekday === 'Sat' || weekday === 'Sun' ? 1 : 0;
}

/** Builds one 10-element Float32-ready causal load feature vector matching Python training. */
export function buildLoadFeatureVector(input: LoadFeatureInput): readonly number[] {
  const parts = zonedParts(input.targetInstant, input.timezone);
  const hourAngle = ((parts.hour + parts.minute / 60) / 24) * 2 * Math.PI;
  return [
    input.horizonHours,
    Math.sin(hourAngle),
    Math.cos(hourAngle),
    isWeekendDay(input.targetInstant, input.timezone),
    input.forecastTempC,
    input.loadLag0W,
    input.loadLag1hW,
    input.loadLag24hW,
    input.loadSameHourHistMeanW,
    input.dailyMeanLoadW,
  ];
}
