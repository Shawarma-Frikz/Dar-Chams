/** Fixed- and tracking-array DC production, inverter AC conversion, and expected-vs-actual loss breakdown. */
import type { Inverter, Pv, Site } from '../config/scenario.ts';
import type { Instant } from '../time/instant.ts';
import type {
  InverterInput,
  InverterOutput,
  PvInput,
  PvOutput,
  WeatherFrame,
} from '../simulation/interfaces.ts';
import type { Step } from '../time/timeline.ts';
import { solarPositionAt } from './solar.ts';
import { calculatePlaneOfArrayIrradiance, type PlaneOfArrayIrradiance } from './plane-of-array.ts';
import { calculateTemperatureDerate, estimatePanelTemperature } from './panel-temperature.ts';
import {
  resolveTrackerOrientation,
  type TrackerOrientation,
  type TrackerOutput,
} from './tracker.ts';
import {
  addWattHours,
  intervalWattHours,
  wattHours,
  watts,
  type WattHours,
} from '../units/energy.ts';
import { zonedParts } from '../time/zone.ts';

const finiteNonNegative = (name: string, value: number): void => {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be finite and non-negative`);
  }
};

const fraction = (name: string, value: number): void => {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${name} must be finite and between 0 and 1`);
  }
};

function shadingLossAt(pv: Pv, site: Site, instant: Instant): number {
  const parts = zonedParts(instant, site.timezone);
  const minuteOfDay = parts.hour * 60 + parts.minute;
  const windows = pv.shading_profile?.windows ?? [];
  let loss = 0;
  for (const window of windows) {
    const [startHour, startMinute] = window.start.split(':').map(Number);
    const [endHour, endMinute] = window.end.split(':').map(Number);
    const start = (startHour ?? 0) * 60 + (startMinute ?? 0);
    const end = (endHour ?? 0) * 60 + (endMinute ?? 0);
    const active =
      start < end
        ? minuteOfDay >= start && minuteOfDay < end
        : minuteOfDay >= start || minuteOfDay < end;
    if (active) loss = Math.max(loss, window.shading_loss);
  }
  return loss;
}

/** Calculates one fixed-array DC output step, preserving each configured multiplier for reporting. */
export function calculatePvOutput(input: PvInput): PvOutput {
  const { system, step, weather, planeOfArray, site, systemDerate } = input;
  finiteNonNegative('installed_dc_kwp', system.installed_dc_kwp);
  finiteNonNegative('planeOfArray.totalWm2', planeOfArray.totalWm2);
  fraction('systemDerate', systemDerate);
  fraction('availability', system.availability);
  fraction('soiling_loss', system.soiling_loss);
  fraction('mismatch_loss', system.mismatch_loss);

  const sunElevationDeg = solarPositionAt(step.start, site).elevation_deg;
  const isNight = sunElevationDeg <= 0;
  const cellTemperature = estimatePanelTemperature({
    ambientTemperature: weather.ambientTemperature,
    planeOfArrayIrradianceWm2: isNight ? 0 : planeOfArray.totalWm2,
    noctDegC: system.noct_degc,
  }).cellTemperature;
  const derate = calculateTemperatureDerate({
    cellTemperature,
    temperatureCoefficientPerDegC: system.temperature_coefficient_per_degc,
    systemDerate,
  });
  const shadingLoss = shadingLossAt(system, site, step.start);
  const factors = {
    temperatureFactor: derate.temperatureFactor,
    systemDerate,
    soilingFactor: 1 - system.soiling_loss,
    mismatchFactor: 1 - system.mismatch_loss,
    shadingFactor: 1 - shadingLoss,
    availabilityFactor: system.availability,
  };
  const stcPower = system.installed_dc_kwp * (isNight ? 0 : planeOfArray.totalWm2);
  const dcPowerValue =
    stcPower *
    factors.temperatureFactor *
    factors.systemDerate *
    factors.soilingFactor *
    factors.mismatchFactor *
    factors.shadingFactor *
    factors.availabilityFactor;
  if (!Number.isFinite(dcPowerValue)) {
    throw new RangeError('PV DC power calculation overflowed a finite result');
  }
  const dcPower = watts(dcPowerValue);
  return {
    dcPower,
    dcEnergy: intervalWattHours(dcPower, step.durationMinutes),
    cellTemperature,
    ...factors,
  };
}

/** Converts array DC power to AC power while preserving inverter, clipping and standby losses. */
export function calculateInverterOutput(input: InverterInput): InverterOutput {
  const { system, step, dcPower } = input;
  finiteNonNegative('dcPower', dcPower);
  if (!Number.isFinite(system.rated_ac_kw) || system.rated_ac_kw <= 0) {
    throw new RangeError('rated_ac_kw must be finite and greater than zero');
  }
  if (!Number.isFinite(system.efficiency) || system.efficiency <= 0 || system.efficiency > 1) {
    throw new RangeError('inverter efficiency must be finite and in (0, 1]');
  }
  finiteNonNegative('standby_w', system.standby_w);
  const ratedAcW = system.rated_ac_kw * 1000;
  if (!Number.isFinite(ratedAcW)) {
    throw new RangeError('rated AC power conversion overflowed');
  }
  const unconstrainedAcW = dcPower * system.efficiency;
  const exceedsRating = unconstrainedAcW > ratedAcW;
  if (exceedsRating && !system.clipping) {
    throw new RangeError(
      'PV input would exceed inverter rated AC capacity while clipping is disabled',
    );
  }
  const acPower = watts(Math.min(unconstrainedAcW, ratedAcW));
  const acEnergy = intervalWattHours(acPower, step.durationMinutes);
  const conversionLoss = wattHours(acEnergy * (1 / system.efficiency - 1));
  const acceptedDcPowerW = acPower / system.efficiency;
  const clippingLoss = intervalWattHours(
    watts(Math.max(0, dcPower - acceptedDcPowerW)),
    step.durationMinutes,
  );
  const standbyLoss = intervalWattHours(watts(system.standby_w), step.durationMinutes);
  return { acPower, acEnergy, conversionLoss, clippingLoss, standbyLoss };
}

/** Builds a reusable pure PV component for the 02.4 port. */
export function createPvModel(): { evaluate(input: PvInput): PvOutput } {
  return { evaluate: calculatePvOutput };
}

/** Builds a reusable pure inverter component for the 02.4 port. */
export function createInverterModel(): { convert(input: InverterInput): InverterOutput } {
  return { convert: calculateInverterOutput };
}

export interface ClearSkyIrradiance {
  readonly globalHorizontalIrradianceWm2: number;
  readonly directNormalIrradianceWm2: number;
  readonly diffuseHorizontalIrradianceWm2: number;
  readonly model: 'haurwitz-meinel-clearsky-v1';
  readonly approximation: true;
  readonly provenance: 'S';
}

export interface PvLossBreakdown {
  readonly clearSkyPoaWm2: number;
  readonly actualPoaWm2: number;
  readonly expectedClearSkyDcEnergy: WattHours;
  readonly expectedClearSkyAcEnergy: WattHours;
  readonly cloudLoss: WattHours;
  readonly temperatureLoss: WattHours;
  readonly temperatureGain: WattHours;
  readonly soilingLoss: WattHours;
  readonly shadingLoss: WattHours;
  readonly systemLoss: WattHours;
  readonly clippingLoss: WattHours;
  readonly conversionLoss: WattHours;
  readonly standbyLoss: WattHours;
  readonly actuatorLoss: WattHours;
  readonly grossAcEnergy: WattHours;
  readonly auxiliaryEnergy: WattHours;
  readonly netDeliveredEnergyWh: number;
}

export interface PvSystemStepInput {
  readonly system: Pv;
  readonly inverter: Inverter;
  readonly step: Step;
  readonly site: Site;
  readonly weather: WeatherFrame;
  readonly systemDerate: number;
  readonly albedo?: number;
  readonly previousOrientation?: TrackerOrientation;
  readonly clearSkyWeather?: Pick<
    WeatherFrame,
    'globalHorizontalIrradianceWm2' | 'directNormalIrradianceWm2' | 'diffuseHorizontalIrradianceWm2'
  >;
}

export interface PvSystemStepOutput {
  readonly tracker: TrackerOutput;
  readonly planeOfArray: PlaneOfArrayIrradiance;
  readonly pv: PvOutput;
  readonly inverter: InverterOutput;
  readonly losses: PvLossBreakdown;
}

/**
 * Estimates horizontal clear-sky GHI/DNI/DHI from apparent solar elevation using
 * a simplified Haurwitz GHI and Meinel air-mass DNI model (approximation class S).
 */
export function estimateClearSkyIrradiance(elevationDeg: number): ClearSkyIrradiance {
  if (!Number.isFinite(elevationDeg)) {
    throw new RangeError('elevationDeg must be finite');
  }
  if (elevationDeg <= 0) {
    return {
      globalHorizontalIrradianceWm2: 0,
      directNormalIrradianceWm2: 0,
      diffuseHorizontalIrradianceWm2: 0,
      model: 'haurwitz-meinel-clearsky-v1',
      approximation: true,
      provenance: 'S',
    };
  }
  const sinEl = Math.sin((elevationDeg * Math.PI) / 180);
  const ghi = 1098 * sinEl * Math.exp(-0.057 / Math.max(sinEl, 0.05));
  const airMass = 1 / (sinEl + 0.50572 * Math.pow(elevationDeg + 6.07995, -1.6364));
  const rawDni = Math.min(1000, 1361 * Math.pow(0.7, Math.pow(airMass, 0.678)));
  const beamHorizontal = Math.min(ghi, rawDni * sinEl);
  const dhi = Math.max(0, ghi - beamHorizontal);
  const dni = sinEl > 1e-6 ? beamHorizontal / sinEl : 0;
  return {
    globalHorizontalIrradianceWm2: ghi,
    directNormalIrradianceWm2: dni,
    diffuseHorizontalIrradianceWm2: dhi,
    model: 'haurwitz-meinel-clearsky-v1',
    approximation: true,
    provenance: 'S',
  };
}

/**
 * Evaluates one step across tracker orientation, dynamic POA transposition,
 * PV DC production, inverter AC conversion, and expected-vs-actual loss attribution.
 */
export function calculatePvSystemStep(input: PvSystemStepInput): PvSystemStepOutput {
  const { system, inverter, step, site, weather, systemDerate, albedo, previousOrientation } =
    input;
  const tracker = resolveTrackerOrientation({
    system,
    step,
    site,
    windSpeedMps: weather.windSpeedMps,
    previousOrientation,
  });
  const activeArray = { tilt_deg: tracker.tilt_deg, azimuth_deg: tracker.azimuth_deg };
  const planeOfArray = calculatePlaneOfArrayIrradiance({
    instant: step.start,
    site,
    array: activeArray,
    weather,
    albedo,
  });
  const pv = calculatePvOutput({
    system,
    step,
    site,
    weather,
    planeOfArray,
    systemDerate,
  });
  const inverterOutput = calculateInverterOutput({
    system: inverter,
    step,
    dcPower: pv.dcPower,
  });

  const sun = solarPositionAt(step.start, site);
  const isDaylight = sun.elevation_deg > 0;
  const clearSkyHoriz = input.clearSkyWeather ?? estimateClearSkyIrradiance(sun.elevation_deg);
  const clearSkyPoa = calculatePlaneOfArrayIrradiance({
    instant: step.start,
    site,
    array: activeArray,
    weather: clearSkyHoriz,
    albedo,
  });

  const clearSkyPoaWm2 = isDaylight ? Math.max(clearSkyPoa.totalWm2, planeOfArray.totalWm2) : 0;
  const actualPoaWm2 = isDaylight ? planeOfArray.totalWm2 : 0;
  const pClearClean = system.installed_dc_kwp * clearSkyPoaWm2;
  const pActualClean = system.installed_dc_kwp * actualPoaWm2;
  const pAfterTemp = pActualClean * pv.temperatureFactor;
  const pAfterSoiling = pAfterTemp * pv.soilingFactor;
  const pAfterShading = pAfterSoiling * pv.shadingFactor;
  const pAfterSystem = pAfterShading * pv.systemDerate * pv.mismatchFactor * pv.availabilityFactor;

  const expectedClearSkyDcEnergy = intervalWattHours(watts(pClearClean), step.durationMinutes);
  const expectedClearSkyAcEnergy = inverter.clipping
    ? calculateInverterOutput({ system: inverter, step, dcPower: watts(pClearClean) }).acEnergy
    : intervalWattHours(watts(pClearClean * inverter.efficiency), step.durationMinutes);

  const cloudLoss = intervalWattHours(
    watts(Math.max(0, pClearClean - pActualClean)),
    step.durationMinutes,
  );
  const temperatureLoss = intervalWattHours(
    watts(Math.max(0, pActualClean - pAfterTemp)),
    step.durationMinutes,
  );
  const temperatureGain = intervalWattHours(
    watts(Math.max(0, pAfterTemp - pActualClean)),
    step.durationMinutes,
  );
  const soilingLoss = intervalWattHours(
    watts(Math.max(0, pAfterTemp - pAfterSoiling)),
    step.durationMinutes,
  );
  const shadingLoss = intervalWattHours(
    watts(Math.max(0, pAfterSoiling - pAfterShading)),
    step.durationMinutes,
  );
  const systemLoss = intervalWattHours(
    watts(Math.max(0, pAfterShading - pAfterSystem)),
    step.durationMinutes,
  );
  const auxiliaryEnergy = addWattHours(inverterOutput.standbyLoss, tracker.actuatorEnergy);

  return {
    tracker,
    planeOfArray,
    pv,
    inverter: inverterOutput,
    losses: {
      clearSkyPoaWm2,
      actualPoaWm2,
      expectedClearSkyDcEnergy,
      expectedClearSkyAcEnergy,
      cloudLoss,
      temperatureLoss,
      temperatureGain,
      soilingLoss,
      shadingLoss,
      systemLoss,
      clippingLoss: inverterOutput.clippingLoss,
      conversionLoss: inverterOutput.conversionLoss,
      standbyLoss: inverterOutput.standbyLoss,
      actuatorLoss: tracker.actuatorEnergy,
      grossAcEnergy: inverterOutput.acEnergy,
      auxiliaryEnergy,
      netDeliveredEnergyWh: inverterOutput.acEnergy - auxiliaryEnergy,
    },
  };
}
