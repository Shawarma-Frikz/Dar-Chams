/**
 * Phase 04A headless vertical-slice coordinator (24h PV + active tracker +
 * battery kWh/SOC + 3-tier dummy load + loss breakdown) and offline Wokwi JSONL
 * telemetry replay parser (04A.1, 04A.4).
 */
import type { Scenario, TrackerMountingMode } from '../config/scenario.ts';
import type { StepTerms, DailyBalance } from '../balance/balance.ts';
import { balanceDay } from '../balance/balance.ts';
import { resolveBatterySpec, type BatterySpec } from '../battery/spec.ts';
import { initialGridStatus, parseOutageWindows } from '../grid/model.ts';
import { calculatePvSystemStep } from '../solar/pv-output.ts';
import { solarPositionAt } from '../solar/solar.ts';
import type { TrackerOrientation } from '../solar/tracker.ts';
import { settleMicrogridStep } from '../storage/microgrid.ts';
import { parseInstant } from '../time/instant.ts';
import { createStepGrid, stepAt } from '../time/timeline.ts';
import { zonedParts } from '../time/zone.ts';
import { kilowattsFromWatts, watts } from '../units/energy.ts';
import { percentFromStateOfCharge, stateOfCharge } from '../units/state-of-charge.ts';
import { createSyntheticWeather } from '../weather.ts';

export interface VerticalSliceOptions {
  readonly horizonHours?: number;
  readonly systemDerate?: number;
}

export interface VerticalSliceTierStatus {
  readonly tier1CriticalW: number;
  readonly tier2ImportantW: number;
  readonly tier3DiscretionaryW: number;
  readonly tier1On: boolean;
  readonly tier2On: boolean;
  readonly tier3On: boolean;
}

export interface VerticalSliceStepLosses {
  readonly expectedClearSkyAcWh: number;
  readonly actualAcWh: number;
  readonly cloudLossWh: number;
  readonly soilingLossWh: number;
  readonly shadingLossWh: number;
  readonly temperatureLossWh: number;
  readonly temperatureGainWh: number;
  readonly systemLossWh: number;
  readonly clippingLossWh: number;
  readonly conversionLossWh: number;
  readonly standbyLossWh: number;
  readonly actuatorLossWh: number;
}

export interface VerticalSliceStepSnapshot {
  readonly index: number;
  readonly timestampMs: number;
  readonly localTimeLabel: string;
  readonly sunElevationDeg: number;
  readonly sunAzimuthDeg: number;
  readonly trackerTiltDeg: number;
  readonly trackerAzimuthDeg: number;
  readonly trackerStowed: boolean;
  readonly trackerMoved: boolean;
  readonly pvDcKw: number;
  readonly pvAcKw: number;
  readonly loadKw: number;
  readonly unservedLoadKwh: number;
  readonly batteryStateOfCharge: number;
  readonly batterySocPercent: number;
  readonly batteryStoredKwh: number;
  readonly batteryUsableKwh: number;
  readonly batteryPowerKw: number;
  readonly batteryMode: 'charging' | 'discharging' | 'idle';
  readonly gridImportKw: number;
  readonly gridExportKw: number;
  readonly gridState: 'connected' | 'islanded';
  readonly tiers: VerticalSliceTierStatus;
  readonly lossesWh: VerticalSliceStepLosses;
  readonly balanceResidualWh: number;
}

export interface VerticalSliceRun {
  readonly scenarioId: string;
  readonly scenarioName: string;
  readonly mode: Scenario['mode'];
  readonly seed: number;
  readonly siteLabel: string;
  readonly timezone: string;
  readonly timestepMinutes: Scenario['simulation']['timestep_minutes'];
  readonly trackerEnabled: boolean;
  readonly mountingMode: TrackerMountingMode;
  readonly batterySpec: BatterySpec;
  readonly steps: readonly VerticalSliceStepSnapshot[];
  readonly dailyBalance: DailyBalance;
  readonly totalExpectedClearSkyAcKwh: number;
  readonly totalActualAcKwh: number;
  readonly totalUnservedLoadKwh: number;
}

export interface WokwiTelemetryFrame {
  readonly schemaVersion: string;
  readonly deviceId: string;
  readonly sourceMode: 'wokwi' | 'physical' | 'replay';
  readonly sequence: number;
  readonly timestampMs: number;
  readonly uptimeS: number;
  readonly ambientTempC: number;
  readonly relativeHumidityPct: number;
  readonly lightProxyUnitless: number;
  readonly provenance: 'S' | 'M';
  readonly quality: 'ok' | 'stale' | 'suspect' | 'error';
  readonly actuators: {
    readonly enabled: boolean;
    readonly servoTiltDeg: number;
    readonly stowed: boolean;
    readonly tier1On: boolean;
    readonly tier2On: boolean;
    readonly tier3On: boolean;
  };
}

export interface WokwiDownlinkCommand {
  readonly schema_version: '0.1.0';
  readonly enable: boolean;
  readonly low_voltage_only: true;
  readonly tilt_deg: number;
  readonly stow: boolean;
  readonly tier1: boolean;
  readonly tier2: boolean;
  readonly tier3: boolean;
  readonly issued_ms: number;
}

const clampTilt = (deg: number): number => Math.max(0, Math.min(90, Math.round(deg * 10) / 10));

function dummyTierLoadPowers(scenario: Scenario, hourFraction: number) {
  let tier1Sum = 0;
  let tier2Sum = 0;
  let tier3Sum = 0;
  for (const app of scenario.household.appliances) {
    const weighted = app.rated_power_w * (app.duty_cycle ?? 0.35);
    if (app.priority === 'critical') tier1Sum += weighted;
    else if (app.priority === 'discretionary') tier3Sum += weighted;
    else tier2Sum += weighted;
  }

  const tier1Base = Math.max(120, Math.round(tier1Sum));
  const daytimeFactor = hourFraction >= 7 && hourFraction <= 22 ? 1.0 : 0.35;
  const eveningPeakFactor =
    hourFraction >= 17.5 && hourFraction <= 22.5
      ? 1.25
      : hourFraction >= 11 && hourFraction <= 16
        ? 0.85
        : 0.2;

  return {
    tier1CriticalW: tier1Base,
    tier2ImportantW: Math.round(Math.max(350, tier2Sum) * daytimeFactor),
    tier3DiscretionaryW: Math.round(Math.max(300, tier3Sum) * eveningPeakFactor),
  };
}

/**
 * Executes a deterministic 24-hour (or scenario-bounded) vertical-slice run
 * combining solar position, active/fixed PV + loss breakdown, a 3-tier dummy
 * load model, battery SOC/kWh dispatch, grid exchange, and ledger verification.
 */
export function runVerticalSlice24h(
  scenario: Scenario,
  options: VerticalSliceOptions = {},
): VerticalSliceRun {
  const horizonHours = Math.min(options.horizonHours ?? 24, scenario.simulation.horizon_hours);
  if (!Number.isFinite(horizonHours) || horizonHours <= 0) {
    throw new RangeError(`horizonHours must be positive, received ${String(horizonHours)}`);
  }
  const systemDerate = options.systemDerate ?? 1;

  const grid = createStepGrid(
    parseInstant(scenario.simulation.start),
    scenario.simulation.timestep_minutes,
    horizonHours * 60,
  );
  const weatherFrames = createSyntheticWeather({
    site: scenario.site,
    grid,
    weather: scenario.weather,
    seed: scenario.simulation.seed,
  });
  const batterySpec = resolveBatterySpec(scenario.battery);
  const parsedOutages = parseOutageWindows(scenario.grid.outages);

  let soc = stateOfCharge(scenario.battery.initial_soc);
  let previousOrientation: TrackerOrientation | undefined;
  let previousGridStatus = initialGridStatus(scenario.mode);

  const steps: VerticalSliceStepSnapshot[] = [];
  const ledgers: StepTerms[] = [];
  let totalExpectedClearSkyAcKwh = 0;
  let totalActualAcKwh = 0;
  let totalUnservedLoadKwh = 0;

  for (let i = 0; i < grid.stepCount; i += 1) {
    const step = stepAt(grid, i);
    const frame = weatherFrames[i]!;
    const local = zonedParts(step.start, scenario.site.timezone);
    const localTimeLabel = `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`;
    const hourFraction = local.hour + local.minute / 60;

    const sun = solarPositionAt(step.start, scenario.site);
    const pvStep = calculatePvSystemStep({
      system: scenario.pv,
      inverter: scenario.inverter,
      step,
      site: scenario.site,
      weather: frame,
      systemDerate,
      previousOrientation,
    });
    previousOrientation = {
      tilt_deg: pvStep.tracker.tilt_deg,
      azimuth_deg: pvStep.tracker.azimuth_deg,
      stowed: pvStep.tracker.stowed,
    };

    const dummyTiers = dummyTierLoadPowers(scenario, hourFraction);
    const reserveSoc = scenario.policies.baseline.reserve_soc;
    const tier1On = true;
    const tier2On = soc > reserveSoc || previousGridStatus.gridAvailable;
    const tier3On = soc > Math.min(batterySpec.effectiveMaxSoc, reserveSoc + 0.08);
    const requestedLoadW =
      dummyTiers.tier1CriticalW +
      (tier2On ? dummyTiers.tier2ImportantW : 0) +
      (tier3On ? dummyTiers.tier3DiscretionaryW : 0);

    const microgrid = settleMicrogridStep({
      step,
      mode: scenario.mode,
      inverter: scenario.inverter,
      battery: scenario.battery,
      grid: scenario.grid,
      stateOfCharge: soc,
      pvDcPower: pvStep.pv.dcPower,
      loadPower: watts(requestedLoadW),
      tariff: scenario.tariff,
      previousGridStatus,
      batterySpec,
      parsedOutages,
    });

    previousGridStatus = microgrid.grid.status;
    soc = microgrid.battery.stateOfCharge;
    ledgers.push(microgrid.ledger);

    const batteryPowerKw =
      microgrid.battery.mode === 'discharging'
        ? kilowattsFromWatts(microgrid.battery.dischargePower)
        : microgrid.battery.mode === 'charging'
          ? -kilowattsFromWatts(microgrid.battery.chargePower)
          : 0;

    const expectedAcKwh = pvStep.losses.expectedClearSkyAcEnergy / 1000;
    const actualAcKwh = microgrid.inverter.deliveredPvAcEnergy / 1000;
    const unservedLoadKwh = microgrid.unservedLoadEnergy / 1000;

    totalExpectedClearSkyAcKwh += expectedAcKwh;
    totalActualAcKwh += actualAcKwh;
    totalUnservedLoadKwh += unservedLoadKwh;

    steps.push({
      index: step.index,
      timestampMs: step.start,
      localTimeLabel,
      sunElevationDeg: sun.elevation_deg,
      sunAzimuthDeg: sun.azimuth_deg,
      trackerTiltDeg: pvStep.tracker.tilt_deg,
      trackerAzimuthDeg: pvStep.tracker.azimuth_deg,
      trackerStowed: pvStep.tracker.stowed,
      trackerMoved: pvStep.tracker.moved,
      pvDcKw: kilowattsFromWatts(pvStep.pv.dcPower),
      pvAcKw: kilowattsFromWatts(
        watts(
          step.durationMinutes > 0
            ? (microgrid.inverter.deliveredPvAcEnergy * 60) / step.durationMinutes
            : 0,
        ),
      ),
      loadKw: kilowattsFromWatts(
        watts(
          step.durationMinutes > 0 ? (microgrid.servedLoadEnergy * 60) / step.durationMinutes : 0,
        ),
      ),
      unservedLoadKwh,
      batteryStateOfCharge: microgrid.battery.stateOfCharge,
      batterySocPercent: percentFromStateOfCharge(microgrid.battery.stateOfCharge),
      batteryStoredKwh: microgrid.battery.storedEnergy,
      batteryUsableKwh: microgrid.battery.usableEnergy,
      batteryPowerKw,
      batteryMode: microgrid.battery.mode,
      gridImportKw: kilowattsFromWatts(microgrid.grid.importPower),
      gridExportKw: kilowattsFromWatts(microgrid.grid.exportPower),
      gridState: microgrid.grid.status.state,
      tiers: {
        tier1CriticalW: dummyTiers.tier1CriticalW,
        tier2ImportantW: dummyTiers.tier2ImportantW,
        tier3DiscretionaryW: dummyTiers.tier3DiscretionaryW,
        tier1On,
        tier2On,
        tier3On,
      },
      lossesWh: {
        expectedClearSkyAcWh: pvStep.losses.expectedClearSkyAcEnergy,
        actualAcWh: microgrid.inverter.deliveredPvAcEnergy,
        cloudLossWh: pvStep.losses.cloudLoss,
        soilingLossWh: pvStep.losses.soilingLoss,
        shadingLossWh: pvStep.losses.shadingLoss,
        temperatureLossWh: pvStep.losses.temperatureLoss,
        temperatureGainWh: pvStep.losses.temperatureGain,
        systemLossWh: pvStep.losses.systemLoss,
        clippingLossWh: microgrid.ledger.clippingLoss,
        conversionLossWh: microgrid.ledger.conversionLoss,
        standbyLossWh: microgrid.ledger.standbyLoss,
        actuatorLossWh: pvStep.losses.actuatorLoss,
      },
      balanceResidualWh: microgrid.balance.residualWh,
    });
  }

  return {
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    mode: scenario.mode,
    seed: scenario.simulation.seed,
    siteLabel: scenario.site.label,
    timezone: scenario.site.timezone,
    timestepMinutes: scenario.simulation.timestep_minutes,
    trackerEnabled: scenario.pv.tracker.enabled,
    mountingMode: pvMountingMode(scenario),
    batterySpec,
    steps,
    dailyBalance: balanceDay(ledgers),
    totalExpectedClearSkyAcKwh,
    totalActualAcKwh,
    totalUnservedLoadKwh,
  };
}

function pvMountingMode(scenario: Scenario): TrackerMountingMode {
  return (
    scenario.pv.tracker.mounting_mode ??
    (scenario.pv.tracker.enabled ? 'single_axis_roof' : 'fixed')
  );
}

/**
 * Parses a single ESP32/Wokwi telemetry JSON object (shared by live MQTT WSS and
 * 60-second offline JSONL replay fixtures). Enforces relative `unitless` light
 * proxies and strictly low-voltage actuator bounds (FR-EMB-06, CON-15).
 */
export function parseWokwiTelemetryPayload(raw: unknown): WokwiTelemetryFrame {
  if (raw === null || typeof raw !== 'object') {
    throw new TypeError('telemetry payload must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const schemaVersion = typeof obj.schema_version === 'string' ? obj.schema_version : '';
  const deviceId = typeof obj.device_id === 'string' ? obj.device_id : '';
  const sourceMode = obj.source_mode;
  if (!schemaVersion || !deviceId) {
    throw new TypeError('telemetry payload requires non-empty schema_version and device_id');
  }
  if (sourceMode !== 'wokwi' && sourceMode !== 'physical' && sourceMode !== 'replay') {
    throw new TypeError(`unsupported telemetry source_mode "${String(sourceMode)}"`);
  }
  const sequence = obj.sequence;
  const timestampMs = obj.timestamp_ms;
  const uptimeS = obj.uptime_s;
  if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 0) {
    throw new RangeError('telemetry sequence must be a non-negative safe integer');
  }
  if (typeof timestampMs !== 'number' || !Number.isSafeInteger(timestampMs) || timestampMs < 0) {
    throw new RangeError('telemetry timestamp_ms must be a non-negative integer');
  }
  if (typeof uptimeS !== 'number' || !Number.isFinite(uptimeS) || uptimeS < 0) {
    throw new RangeError('telemetry uptime_s must be finite and non-negative');
  }

  let ambientTempC = Number.NaN;
  let relativeHumidityPct = Number.NaN;
  let lightProxyUnitless = Number.NaN;
  let provenance: 'S' | 'M' = sourceMode === 'physical' ? 'M' : 'S';
  let quality: 'ok' | 'stale' | 'suspect' | 'error' = 'ok';

  if (Array.isArray(obj.measurements)) {
    for (const item of obj.measurements) {
      if (item === null || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      const val = typeof m.value === 'number' ? m.value : Number.NaN;
      if (m.class === 'M' || m.class === 'S') provenance = m.class;
      if (m.quality === 'stale' || m.quality === 'suspect' || m.quality === 'error') {
        quality = m.quality;
      }
      if (m.name === 'ambient_temp_c') ambientTempC = val;
      if (m.name === 'relative_humidity_pct') relativeHumidityPct = val;
      if (m.name === 'light_proxy') {
        if (m.unit !== undefined && m.unit !== 'unitless') {
          throw new TypeError('light_proxy must declare unit "unitless" (FR-EMB-06)');
        }
        lightProxyUnitless = val;
      }
    }
  } else {
    ambientTempC = typeof obj.ambient_temp_c === 'number' ? obj.ambient_temp_c : Number.NaN;
    relativeHumidityPct =
      typeof obj.relative_humidity_pct === 'number' ? obj.relative_humidity_pct : Number.NaN;
    lightProxyUnitless = typeof obj.light_proxy === 'number' ? obj.light_proxy : Number.NaN;
  }

  if (!Number.isFinite(ambientTempC) || ambientTempC < -40 || ambientTempC > 85) {
    throw new RangeError(`ambient_temp_c out of DHT22 range [-40, 85]: ${ambientTempC}`);
  }
  if (
    !Number.isFinite(relativeHumidityPct) ||
    relativeHumidityPct < 0 ||
    relativeHumidityPct > 100
  ) {
    throw new RangeError(`relative_humidity_pct out of [0, 100]: ${relativeHumidityPct}`);
  }
  if (!Number.isFinite(lightProxyUnitless) || lightProxyUnitless < 0 || lightProxyUnitless > 1023) {
    throw new RangeError(`light_proxy out of ADC1 [0, 1023] range: ${lightProxyUnitless}`);
  }

  const rawAct =
    obj.actuators !== null && typeof obj.actuators === 'object'
      ? (obj.actuators as Record<string, unknown>)
      : {};
  const servoTiltDeg = typeof rawAct.servo_tilt_deg === 'number' ? rawAct.servo_tilt_deg : 0;
  if (!Number.isFinite(servoTiltDeg) || servoTiltDeg < 0 || servoTiltDeg > 90) {
    throw new RangeError(`servo_tilt_deg must lie in [0, 90], received ${servoTiltDeg}`);
  }

  return {
    schemaVersion,
    deviceId,
    sourceMode,
    sequence,
    timestampMs,
    uptimeS,
    ambientTempC,
    relativeHumidityPct,
    lightProxyUnitless,
    provenance,
    quality,
    actuators: {
      enabled: Boolean(rawAct.enabled),
      servoTiltDeg,
      stowed: Boolean(rawAct.stowed),
      tier1On: Boolean(rawAct.tier1_on),
      tier2On: Boolean(rawAct.tier2_on),
      tier3On: Boolean(rawAct.tier3_on),
    },
  };
}

/** Parses a committed offline Wokwi JSONL replay fixture into validated telemetry frames. */
export function parseWokwiReplayJsonl(jsonlText: string): readonly WokwiTelemetryFrame[] {
  const frames: WokwiTelemetryFrame[] = [];
  const lines = jsonlText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      throw new SyntaxError(
        `invalid JSONL on line ${i + 1}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    frames.push(parseWokwiTelemetryPayload(parsed));
  }
  if (frames.length === 0) {
    throw new RangeError('offline replay JSONL contains no telemetry frames');
  }
  return frames;
}

/** Builds a strictly bounded <= 5V low-voltage Wokwi downlink payload from a step snapshot. */
export function buildWokwiDownlinkCommand(
  step: VerticalSliceStepSnapshot,
  options: { readonly enable?: boolean; readonly issuedMs?: number } = {},
): WokwiDownlinkCommand {
  return {
    schema_version: '0.1.0',
    enable: options.enable ?? true,
    low_voltage_only: true,
    tilt_deg: clampTilt(step.trackerTiltDeg),
    stow: step.trackerStowed,
    tier1: step.tiers.tier1On,
    tier2: step.tiers.tier2On,
    tier3: step.tiers.tier3On,
    issued_ms: options.issuedMs ?? step.timestampMs,
  };
}
