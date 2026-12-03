/**
 * Strictly causal persistence, time-of-day, and weather-driven naïve forecast baselines
 * built and scored before training ML models (`FR-FCT-02`, `FR-FCT-03`, `07.2`).
 */
import type { Site } from '../config/scenario.ts';
import { solarPositionAt } from '../solar/solar.ts';
import type { Instant } from '../time/instant.ts';
import { zonedParts } from '../time/zone.ts';
import { watts, type Watts } from '../units/energy.ts';
import type { ForecastBaselineName, ForecastPoint } from './types.ts';

export interface HistoricalObservation {
  readonly instant: Instant;
  readonly watts: Watts;
}

export interface BaselineSeriesResult {
  readonly baselineName: ForecastBaselineName;
  readonly points: readonly ForecastPoint[];
}

/** Causal persistence baseline: repeats the latest observed output at origin `t`. */
export function forecastPersistenceBaseline(input: {
  readonly originInstant: Instant;
  readonly originObservedWatts: Watts;
  readonly targetInstants: readonly { readonly horizonHours: number; readonly instant: Instant }[];
}): BaselineSeriesResult {
  const held = Math.max(0, input.originObservedWatts);
  return {
    baselineName: 'persistence',
    points: input.targetInstants.map((slot) => {
      if (slot.instant <= input.originInstant) {
        throw new RangeError('Target instant must be strictly after forecast origin (FR-FCT-03).');
      }
      return {
        horizonHours: slot.horizonHours,
        targetInstant: slot.instant,
        predictedWatts: watts(held),
        provenance: 'F',
      };
    }),
  };
}

/**
 * Strictly causal time-of-day baseline: averages past observations at the same site
 * local hour strictly at or before `originInstant` (`FR-FCT-02`, `FR-FCT-03`).
 */
export function forecastTimeOfDayBaseline(input: {
  readonly originInstant: Instant;
  readonly history: readonly HistoricalObservation[];
  readonly timezone: string;
  readonly targetInstants: readonly { readonly horizonHours: number; readonly instant: Instant }[];
}): BaselineSeriesResult {
  const causalHistory = input.history.filter((obs) => obs.instant <= input.originInstant);
  if (causalHistory.length === 0) {
    throw new RangeError('Causal history cannot be empty for time_of_day baseline.');
  }
  const byHour = new Map<number, { sum: number; count: number }>();
  for (const obs of causalHistory) {
    const hour = zonedParts(obs.instant, input.timezone).hour;
    const prev = byHour.get(hour) ?? { sum: 0, count: 0 };
    byHour.set(hour, { sum: prev.sum + obs.watts, count: prev.count + 1 });
  }
  const latest = causalHistory[causalHistory.length - 1]!.watts;

  return {
    baselineName: 'time_of_day',
    points: input.targetInstants.map((slot) => {
      if (slot.instant <= input.originInstant) {
        throw new RangeError('Target instant must be strictly after forecast origin (FR-FCT-03).');
      }
      const hour = zonedParts(slot.instant, input.timezone).hour;
      const bucket = byHour.get(hour);
      const predicted = bucket && bucket.count > 0 ? bucket.sum / bucket.count : latest;
      return {
        horizonHours: slot.horizonHours,
        targetInstant: slot.instant,
        predictedWatts: watts(Math.max(0, predicted)),
        provenance: 'F',
      };
    }),
  };
}

/**
 * Uncalibrated weather-driven PV proxy (`0.85 * installed_dc_kwp * GHI` during daylight):
 * isolates pure meteorological skill so learned models prove genuine improvement.
 */
export function forecastPvWeatherDrivenBaseline(input: {
  readonly originInstant: Instant;
  readonly site: Site;
  readonly installedDcKwp: number;
  readonly targets: readonly {
    readonly horizonHours: number;
    readonly instant: Instant;
    readonly forecastGhiWm2: number;
  }[];
}): BaselineSeriesResult {
  return {
    baselineName: 'weather_driven',
    points: input.targets.map((slot) => {
      if (slot.instant <= input.originInstant) {
        throw new RangeError('Target instant must be strictly after forecast origin (FR-FCT-03).');
      }
      const sunEl = solarPositionAt(slot.instant, input.site).elevation_deg;
      const estimatedW =
        sunEl > 0 ? Math.max(0, input.installedDcKwp * slot.forecastGhiWm2 * 0.85) : 0;
      return {
        horizonHours: slot.horizonHours,
        targetInstant: slot.instant,
        predictedWatts: watts(estimatedW),
        provenance: 'F',
      };
    }),
  };
}

/**
 * Simple causal temperature-aware household load baseline extending same-hour trailing mean
 * with a linear cooling increment above 24 °C.
 */
export function forecastLoadWeatherDrivenBaseline(input: {
  readonly originInstant: Instant;
  readonly history: readonly HistoricalObservation[];
  readonly timezone: string;
  readonly targets: readonly {
    readonly horizonHours: number;
    readonly instant: Instant;
    readonly forecastTempC: number;
  }[];
}): BaselineSeriesResult {
  const tod = forecastTimeOfDayBaseline({
    originInstant: input.originInstant,
    history: input.history,
    timezone: input.timezone,
    targetInstants: input.targets.map((t) => ({
      horizonHours: t.horizonHours,
      instant: t.instant,
    })),
  });
  return {
    baselineName: 'weather_driven',
    points: tod.points.map((pt, idx) => {
      const tempC = input.targets[idx]!.forecastTempC;
      const coolingBump = Math.max(0, tempC - 24) * 20;
      return {
        ...pt,
        predictedWatts: watts(Math.max(0, pt.predictedWatts + coolingBump)),
      };
    }),
  };
}
