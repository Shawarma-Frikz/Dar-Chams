/** Active solar tracking solver for fixed, single-axis roof, and dual-axis ground arrays. */
import type { Pv, TrackerMountingMode } from '../config/scenario.ts';
import type { Step } from '../time/timeline.ts';
import {
  intervalWattHours,
  wattHours,
  watts,
  type WattHours,
  type Watts,
} from '../units/energy.ts';
import { solarPositionAt, type SolarCoordinates } from './solar.ts';

/** Explicit candidate defaults when an enabled tracker omits optional mechanical parameters. */
export const DEFAULT_TRACKER_PARAMETERS = {
  single_axis_roof: {
    minTiltDeg: 5,
    maxTiltDeg: 60,
    minAzimuthDeg: 0,
    maxAzimuthDeg: 359.9,
    deadbandDeg: 2,
    stowTiltDeg: 10,
    stowWindMps: 15,
    actuatorPowerW: 15,
    idlePowerW: 1,
  },
  dual_axis_ground: {
    minTiltDeg: 0,
    maxTiltDeg: 85,
    minAzimuthDeg: 0,
    maxAzimuthDeg: 359.9,
    deadbandDeg: 2,
    stowTiltDeg: 10,
    stowWindMps: 15,
    actuatorPowerW: 25,
    idlePowerW: 2,
  },
} as const;

export type TrackerStowReason = 'none' | 'night' | 'high_wind';

export interface TrackerOrientation {
  readonly tilt_deg: number;
  readonly azimuth_deg: number;
  readonly stowed: boolean;
}

export interface TrackerInput {
  readonly system: Pv;
  readonly step: Step;
  readonly site: SolarCoordinates;
  readonly windSpeedMps: number;
  readonly previousOrientation?: TrackerOrientation;
}

export interface TrackerOutput {
  readonly mountingMode: TrackerMountingMode;
  readonly tilt_deg: number;
  readonly azimuth_deg: number;
  readonly targetTiltDeg: number;
  readonly targetAzimuthDeg: number;
  readonly stowed: boolean;
  readonly stowReason: TrackerStowReason;
  readonly moved: boolean;
  readonly actuatorPower: Watts;
  readonly actuatorEnergy: WattHours;
  readonly provenance: 'S';
}

const degreesToRadians = (degrees: number): number => (degrees * Math.PI) / 180;
const radiansToDegrees = (radians: number): number => (radians * 180) / Math.PI;
const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const normalizeAzimuth = (deg: number): number => {
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod;
};

const shortestAzimuthDelta = (a: number, b: number): number => {
  const diff = Math.abs(normalizeAzimuth(a) - normalizeAzimuth(b));
  return Math.min(diff, 360 - diff);
};

const bounded = (name: string, value: number, min: number, max: number): void => {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} must be finite and between ${min} and ${max}`);
  }
};

/**
 * Resolves the active array tilt/azimuth, stow state, and actuator energy for one step.
 * Fixed arrays incur zero actuator energy and keep their configured tilt and azimuth.
 */
export function resolveTrackerOrientation(input: TrackerInput): TrackerOutput {
  const { system, step, site, windSpeedMps, previousOrientation } = input;
  bounded('system.tilt_deg', system.tilt_deg, 0, 90);
  if (!Number.isFinite(system.azimuth_deg) || system.azimuth_deg < 0 || system.azimuth_deg >= 360) {
    throw new RangeError('system.azimuth_deg must be finite and in [0, 360)');
  }
  if (!Number.isFinite(windSpeedMps) || windSpeedMps < 0) {
    throw new RangeError('windSpeedMps must be finite and non-negative');
  }

  const { tracker } = system;
  if (!tracker.enabled) {
    if (tracker.mounting_mode !== undefined && tracker.mounting_mode !== 'fixed') {
      throw new RangeError('mounting_mode must be "fixed" when tracker.enabled is false');
    }
    return {
      mountingMode: 'fixed',
      tilt_deg: system.tilt_deg,
      azimuth_deg: system.azimuth_deg,
      targetTiltDeg: system.tilt_deg,
      targetAzimuthDeg: system.azimuth_deg,
      stowed: false,
      stowReason: 'none',
      moved: false,
      actuatorPower: watts(0),
      actuatorEnergy: wattHours(0),
      provenance: 'S',
    };
  }

  const mountingMode: 'single_axis_roof' | 'dual_axis_ground' =
    tracker.mounting_mode === 'dual_axis_ground' ||
    (tracker.mounting_mode === undefined && tracker.axes === 2)
      ? 'dual_axis_ground'
      : 'single_axis_roof';

  if (tracker.mounting_mode === 'fixed') {
    throw new RangeError('mounting_mode cannot be "fixed" when tracker.enabled is true');
  }
  if (mountingMode === 'single_axis_roof' && tracker.axes !== 1) {
    throw new RangeError('single_axis_roof tracking requires axes === 1');
  }
  if (mountingMode === 'dual_axis_ground' && tracker.axes !== 2) {
    throw new RangeError('dual_axis_ground tracking requires axes === 2');
  }

  const defaults = DEFAULT_TRACKER_PARAMETERS[mountingMode];
  const minTiltDeg = tracker.min_tilt_deg ?? defaults.minTiltDeg;
  const maxTiltDeg = tracker.max_tilt_deg ?? defaults.maxTiltDeg;
  const minAzimuthDeg = tracker.min_azimuth_deg ?? defaults.minAzimuthDeg;
  const maxAzimuthDeg = tracker.max_azimuth_deg ?? defaults.maxAzimuthDeg;
  const deadbandDeg = tracker.deadband_deg ?? defaults.deadbandDeg;
  const stowTiltDeg = tracker.stow_tilt_deg ?? defaults.stowTiltDeg;
  const stowWindMps = tracker.stow_wind_mps ?? defaults.stowWindMps;
  const actuatorPowerW = tracker.actuator_power_w ?? defaults.actuatorPowerW;
  const idlePowerW = tracker.idle_power_w ?? defaults.idlePowerW;

  bounded('min_tilt_deg', minTiltDeg, 0, 90);
  bounded('max_tilt_deg', maxTiltDeg, 0, 90);
  if (minTiltDeg > maxTiltDeg) {
    throw new RangeError('min_tilt_deg must be less than or equal to max_tilt_deg');
  }
  bounded('min_azimuth_deg', minAzimuthDeg, 0, 359.999999);
  bounded('max_azimuth_deg', maxAzimuthDeg, 0, 359.999999);
  if (minAzimuthDeg > maxAzimuthDeg) {
    throw new RangeError('min_azimuth_deg must be less than or equal to max_azimuth_deg');
  }
  bounded('deadband_deg', deadbandDeg, 0, 15);
  bounded('stow_tilt_deg', stowTiltDeg, 0, 90);
  if (!Number.isFinite(stowWindMps) || stowWindMps <= 0) {
    throw new RangeError('stow_wind_mps must be finite and greater than zero');
  }
  if (!Number.isFinite(actuatorPowerW) || actuatorPowerW < 0) {
    throw new RangeError('actuator_power_w must be finite and non-negative');
  }
  if (!Number.isFinite(idlePowerW) || idlePowerW < 0) {
    throw new RangeError('idle_power_w must be finite and non-negative');
  }

  const sun = solarPositionAt(step.start, site);
  const stowReason: TrackerStowReason =
    windSpeedMps >= stowWindMps ? 'high_wind' : sun.elevation_deg <= 0 ? 'night' : 'none';
  const stowed = stowReason !== 'none';

  let targetTiltDeg: number;
  let targetAzimuthDeg: number;

  if (stowed) {
    targetTiltDeg = stowTiltDeg;
    targetAzimuthDeg = system.azimuth_deg;
  } else if (mountingMode === 'single_axis_roof') {
    const zenithRad = degreesToRadians(90 - sun.elevation_deg);
    const cosAzDiff = Math.cos(degreesToRadians(sun.azimuth_deg - system.azimuth_deg));
    const optimalTiltDeg =
      cosAzDiff > 0 ? radiansToDegrees(Math.atan(Math.tan(zenithRad) * cosAzDiff)) : 0;
    targetTiltDeg = clamp(optimalTiltDeg, minTiltDeg, maxTiltDeg);
    targetAzimuthDeg = system.azimuth_deg;
  } else {
    targetTiltDeg = clamp(90 - sun.elevation_deg, minTiltDeg, maxTiltDeg);
    targetAzimuthDeg = clamp(normalizeAzimuth(sun.azimuth_deg), minAzimuthDeg, maxAzimuthDeg);
  }

  let tiltDeg = targetTiltDeg;
  let azimuthDeg = targetAzimuthDeg;
  let moved: boolean;

  if (previousOrientation) {
    const tiltDelta = Math.abs(targetTiltDeg - previousOrientation.tilt_deg);
    const azDelta = shortestAzimuthDelta(targetAzimuthDeg, previousOrientation.azimuth_deg);
    const maxDelta = Math.max(tiltDelta, azDelta);
    if (!stowed && !previousOrientation.stowed && maxDelta < deadbandDeg) {
      tiltDeg = previousOrientation.tilt_deg;
      azimuthDeg = previousOrientation.azimuth_deg;
      moved = false;
    } else if (stowed && previousOrientation.stowed && maxDelta < 1e-9) {
      tiltDeg = previousOrientation.tilt_deg;
      azimuthDeg = previousOrientation.azimuth_deg;
      moved = false;
    } else {
      moved = maxDelta >= 1e-9;
    }
  } else {
    const tiltDelta = Math.abs(targetTiltDeg - system.tilt_deg);
    const azDelta = shortestAzimuthDelta(targetAzimuthDeg, system.azimuth_deg);
    const maxDelta = Math.max(tiltDelta, azDelta);
    moved = stowed ? maxDelta >= 1e-9 : maxDelta >= Math.max(deadbandDeg, 1e-9);
  }

  const actuatorPower = watts(moved ? actuatorPowerW : idlePowerW);
  const actuatorEnergy = intervalWattHours(actuatorPower, step.durationMinutes);

  return {
    mountingMode,
    tilt_deg: tiltDeg,
    azimuth_deg: azimuthDeg,
    targetTiltDeg,
    targetAzimuthDeg,
    stowed,
    stowReason,
    moved,
    actuatorPower,
    actuatorEnergy,
    provenance: 'S',
  };
}
