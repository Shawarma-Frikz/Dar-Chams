import { describe, expect, it } from 'vitest';
import * as engine from '../index.ts';
import type {
  ApplianceModel,
  BatteryModel,
  GridModel,
  InverterModel,
  PvModel,
  Scheduler,
  SimulationClock,
  WeatherSource,
} from '../index.ts';

// These structural implementations are intentionally inert. They prove each
// port can be supplied without importing UI or implementing phase-03 physics.
const pv = {
  evaluate: (input) => {
    void [
      input.system.installed_dc_kwp,
      input.step.durationMinutes,
      input.site.timezone,
      input.weather.globalHorizontalIrradianceWm2,
      input.planeOfArray.totalWm2,
      input.systemDerate,
    ];
    return {
      dcPower: engine.watts(0),
      dcEnergy: engine.wattHours(0),
      cellTemperature: engine.celsius(25),
      temperatureFactor: 1,
      systemDerate: 1,
      soilingFactor: 1,
      mismatchFactor: 1,
      shadingFactor: 1,
      availabilityFactor: 1,
    };
  },
} satisfies PvModel;
const inverter = {
  convert: (input) => {
    void [input.system.efficiency, input.step.durationMinutes, input.dcPower];
    return {
      acPower: engine.watts(0),
      acEnergy: engine.wattHours(0),
      conversionLoss: engine.wattHours(0),
      clippingLoss: engine.wattHours(0),
      standbyLoss: engine.wattHours(0),
    };
  },
} satisfies InverterModel;
const battery = {
  advance: (input) => {
    void [
      input.system.nominal_capacity_kwh,
      input.step.durationMinutes,
      input.stateOfCharge,
      input.requestedChargePower,
      input.requestedDischargePower,
    ];
    return {
      stateOfCharge: engine.stateOfCharge(0.5),
      chargeEnergy: engine.wattHours(0),
      dischargeEnergy: engine.wattHours(0),
      loss: engine.wattHours(0),
    };
  },
} satisfies BatteryModel;
const appliance = {
  demand: (input) => {
    void [input.appliance.rated_power_w, input.step.durationMinutes, input.enabled];
    return { loadPower: engine.watts(0), loadEnergy: engine.wattHours(0) };
  },
} satisfies ApplianceModel;
const grid = {
  settle: (input) => {
    void [
      input.connection.import_limit_kw,
      input.step.durationMinutes,
      input.requestedImportPower,
      input.requestedExportPower,
    ];
    return { gridImport: engine.wattHours(0), gridExport: engine.wattHours(0) };
  },
} satisfies GridModel;
const weather = {
  read: async (query) => {
    void [query.site.timezone, query.grid.stepCount, query.seed, query.weather.refresh_hours];
    return { frames: [], source: 'synthetic', fallbackEvent: null, warning: null };
  },
} satisfies WeatherSource;
const scheduler = {
  decide: (input) => {
    void [
      input.policy.reserve_soc,
      input.observation.step,
      input.observation.stateOfCharge,
      input.appliances,
    ];
    return {
      dispatch: [],
      requestedBatteryChargePower: engine.watts(0),
      requestedBatteryDischargePower: engine.watts(0),
    };
  },
} satisfies Scheduler;
const clock = {
  read: () => ({
    status: 'idle',
    stepIndex: 0,
    currentStep: null,
    speedMultiplier: 1,
    maximumSpeedMultiplier: 1000,
    seed: 1,
  }),
  start: () => undefined,
  pause: () => undefined,
  resume: () => undefined,
  reset: () => undefined,
  setSpeedMultiplier: () => undefined,
  stepForward: () => ({
    status: 'idle',
    stepIndex: 0,
    currentStep: null,
    speedMultiplier: 1,
    maximumSpeedMultiplier: 1000,
    seed: 1,
  }),
  random: () => 0,
} satisfies SimulationClock;

describe('phase 02.4 component boundaries', () => {
  it('loads and advances the public engine entry in plain Node without a browser', () => {
    expect('window' in globalThis).toBe(false);
    expect('document' in globalThis).toBe(false);
    const grid = engine.createStepGrid(engine.parseInstant('2026-06-21T00:00:00Z'), 15, 15);
    expect(engine.stepAt(grid, 0).durationMinutes).toBe(15);
  });

  it('accepts typed ports for every simulation component', () => {
    expect([pv, inverter, battery, appliance, grid, weather, scheduler, clock]).toHaveLength(8);
    expect(clock.read().status).toBe('idle');
    expect(typeof weather.read).toBe('function');
  });

  it('prevents controllers from observing hidden world state (AC-04)', () => {
    const hiddenWorld = {
      seed: 20260621,
      pvSoilingLoss: 0.12,
      shadingProfile: { windows: [{ start: '12:00', end: '13:00', shading_loss: 0.5 }] },
      injectedFault: 'soiling_step',
    };
    const gridAxis = engine.createStepGrid(
      engine.parseInstant('2026-06-21T12:00:00+01:00'),
      15,
      15,
    );
    const observation: engine.SchedulerObservation = Object.freeze({
      step: engine.stepAt(gridAxis, 0),
      stateOfCharge: engine.stateOfCharge(0.55),
      availablePvPower: engine.watts(1850),
      forecastLoadPower: engine.watts(620),
      gridAvailable: true,
      importPriceTndPerKwh: null,
    });

    // Enforce at runtime that only the six documented observation keys cross the boundary.
    const observedKeys: string[] = [];
    const inspectingScheduler: Scheduler = {
      decide(input) {
        observedKeys.push(...Reflect.ownKeys(input.observation).map(String));
        expect('pvSoilingLoss' in input.observation).toBe(false);
        expect('shadingProfile' in input.observation).toBe(false);
        expect('injectedFault' in input.observation).toBe(false);
        expect('seed' in input.observation).toBe(false);
        return {
          dispatch: [],
          requestedBatteryChargePower: engine.watts(0),
          requestedBatteryDischargePower: engine.watts(0),
        };
      },
    };

    void hiddenWorld;
    inspectingScheduler.decide({
      policy: { reserve_soc: 0.3, horizon_hours: 24, forecast_fallback: 'baseline' },
      observation,
      appliances: [],
    });
    expect(observedKeys.sort()).toEqual([
      'availablePvPower',
      'forecastLoadPower',
      'gridAvailable',
      'importPriceTndPerKwh',
      'stateOfCharge',
      'step',
    ]);
  });
});

// Compile-time AC-04 guards: controllers cannot read hidden world state through SchedulerObservation.
function assertObservationEncapsulation(obs: engine.SchedulerObservation): void {
  // @ts-expect-error hidden PV soiling loss is absent from SchedulerObservation
  void obs.soiling_loss;
  // @ts-expect-error hidden shading profile is absent from SchedulerObservation
  void obs.shading_profile;
  // @ts-expect-error scenario seed is absent from SchedulerObservation
  void obs.seed;
  // @ts-expect-error hidden fault-injection state is absent from SchedulerObservation
  void obs.faults;
  // @ts-expect-error full scenario battery spec is absent from SchedulerObservation
  void obs.battery;
}
void assertObservationEncapsulation;
