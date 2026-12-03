/**
 * Phase 05.1 & 05.2 shared house/room/appliance twin schema, core appliance
 * catalogue, four household presets, and deterministic seeded load traces
 * (FR-LOD-01, FR-LOD-02, FR-LOD-04, FR-LOD-07).
 */
import type {
  Appliance,
  Household,
  Room,
  TimestepMinutes,
  TimeWindow,
} from '../config/scenario.ts';
import {
  addWattHours,
  intervalWattHours,
  kilowattHoursFromWattHours,
  wattHours,
  watts,
  type KilowattHours,
  type WattHours,
  type Watts,
} from '../units/energy.ts';
import { parseInstant } from '../time/instant.ts';
import { createStepGrid, stepAt, type StepGrid } from '../time/timeline.ts';
import { zonedParts } from '../time/zone.ts';
import { classifyApplianceTier, type ApplianceHilTier } from './tiers.ts';

export type HouseholdPresetName = Household['preset'];

export interface OccupancyPeriod extends TimeWindow {
  readonly occupancyFactor: number;
  readonly occupiedRooms: readonly string[];
}

export interface RoomTwinEntity {
  readonly entityId: string;
  readonly meshId: string;
  readonly roomId: string;
  readonly name: string;
  readonly type: Room['type'];
  readonly applianceEntityIds: readonly string[];
}

export interface ApplianceTwinEntity {
  readonly entityId: string;
  readonly meshId: string;
  readonly applianceId: string;
  readonly roomEntityId: string;
  readonly roomId: string;
  readonly name: string;
  readonly ratedPowerWatts: Watts;
  readonly hilTier: ApplianceHilTier;
}

export interface HouseTwinBinding {
  readonly preset: HouseholdPresetName;
  readonly rooms: readonly RoomTwinEntity[];
  readonly appliances: readonly ApplianceTwinEntity[];
  readonly occupancySchedule: readonly OccupancyPeriod[];
  readonly entityByMeshId: Readonly<Record<string, string>>;
}

export interface ApplianceCycleSpec {
  readonly applianceId: string;
  readonly cycleDurationMinutes: number;
  readonly cycleStepCount: number;
  readonly cycleEnergyWh: WattHours;
  readonly cycleEnergyKwh: KilowattHours;
  readonly nonInterruptible: boolean;
}

export interface ApplianceStepLoad {
  readonly applianceId: string;
  readonly scheduledActive: boolean;
  readonly powerWatts: Watts;
  readonly energyWh: WattHours;
}

export interface HouseholdStepTrace {
  readonly stepIndex: number;
  readonly totalLoadWatts: Watts;
  readonly totalEnergyWh: WattHours;
  readonly perAppliance: readonly ApplianceStepLoad[];
}

export interface ApplianceEnergyTotal {
  readonly applianceId: string;
  readonly name: string;
  readonly roomId: string;
  readonly hilTier: ApplianceHilTier;
  readonly totalEnergyWh: WattHours;
  readonly totalEnergyKwh: KilowattHours;
  readonly activeSteps: number;
}

export interface HouseholdLoadTrace {
  readonly preset: HouseholdPresetName;
  readonly seed: number;
  readonly stepCount: number;
  readonly steps: readonly HouseholdStepTrace[];
  readonly totalsByAppliance: readonly ApplianceEnergyTotal[];
  readonly totalHouseholdEnergyWh: WattHours;
  readonly totalHouseholdEnergyKwh: KilowattHours;
}

const DEFAULT_ROOMS: readonly Room[] = [
  { id: 'living_room', name: 'Living room', type: 'living' },
  { id: 'kitchen', name: 'Kitchen', type: 'kitchen' },
  { id: 'bedrooms', name: 'Bedrooms', type: 'bedroom' },
  { id: 'bathroom', name: 'Bathroom', type: 'wet' },
  { id: 'utility', name: 'Utility room', type: 'utility' },
  { id: 'garden', name: 'Garden', type: 'outdoor' },
];

/** Canonical Phase 05.2 nine-appliance core catalogue. */
export const CORE_APPLIANCE_CATALOGUE: readonly Appliance[] = [
  {
    id: 'fridge',
    name: 'Refrigerator',
    room: 'kitchen',
    rated_power_w: 150,
    priority: 'critical',
    controllable: false,
    profile: 'duty_cycle',
    duty_cycle: 0.35,
  },
  {
    id: 'living_lights',
    name: 'Living room lighting',
    room: 'living_room',
    rated_power_w: 40,
    priority: 'important',
    controllable: true,
    profile: 'schedule',
    schedule: { start: '18:00', end: '23:30' },
  },
  {
    id: 'tv',
    name: 'Television',
    room: 'living_room',
    rated_power_w: 110,
    priority: 'discretionary',
    controllable: true,
    profile: 'schedule',
    schedule: { start: '19:00', end: '23:00' },
  },
  {
    id: 'pc',
    name: 'Desktop & workstation',
    room: 'living_room',
    rated_power_w: 140,
    priority: 'important',
    controllable: true,
    profile: 'schedule',
    schedule: { start: '09:00', end: '17:30' },
  },
  {
    id: 'ac',
    name: 'Air conditioner',
    room: 'bedrooms',
    rated_power_w: 1200,
    priority: 'discretionary',
    controllable: true,
    profile: 'schedule',
    schedule: { start: '14:00', end: '18:00' },
  },
  {
    id: 'washing_machine',
    name: 'Washing machine',
    room: 'utility',
    rated_power_w: 500,
    priority: 'flexible',
    controllable: true,
    profile: 'flexible_window',
    flexibility: {
      earliest: '09:00',
      latest: '18:00',
      duration_minutes: 120,
      non_interruptible: true,
    },
  },
  {
    id: 'dishwasher',
    name: 'Dishwasher',
    room: 'kitchen',
    rated_power_w: 1200,
    priority: 'flexible',
    controllable: true,
    profile: 'flexible_window',
    flexibility: {
      earliest: '19:00',
      latest: '23:59',
      duration_minutes: 60,
      non_interruptible: true,
    },
  },
  {
    id: 'water_heater',
    name: 'Water heater',
    room: 'bathroom',
    rated_power_w: 1500,
    priority: 'flexible',
    controllable: true,
    profile: 'flexible_window',
    flexibility: {
      earliest: '10:00',
      latest: '18:00',
      duration_minutes: 120,
      non_interruptible: true,
    },
  },
  {
    id: 'irrigation_pump',
    name: 'Irrigation pump',
    room: 'garden',
    rated_power_w: 750,
    priority: 'flexible',
    controllable: true,
    profile: 'flexible_window',
    flexibility: {
      earliest: '06:00',
      latest: '17:00',
      duration_minutes: 60,
      non_interruptible: true,
    },
  },
];

const DEFAULT_OCCUPANCY: Record<HouseholdPresetName, readonly OccupancyPeriod[]> = {
  economical: [
    { start: '06:30', end: '08:30', occupancyFactor: 0.8, occupiedRooms: ['kitchen', 'bathroom'] },
    {
      start: '18:00',
      end: '22:30',
      occupancyFactor: 0.9,
      occupiedRooms: ['living_room', 'kitchen', 'bedrooms'],
    },
  ],
  typical: [
    { start: '07:00', end: '09:00', occupancyFactor: 0.9, occupiedRooms: ['kitchen', 'bathroom'] },
    {
      start: '13:00',
      end: '23:30',
      occupancyFactor: 1.0,
      occupiedRooms: ['living_room', 'kitchen', 'bedrooms'],
    },
  ],
  'high-consumption': [
    {
      start: '06:30',
      end: '23:59',
      occupancyFactor: 1.0,
      occupiedRooms: ['living_room', 'kitchen', 'bedrooms', 'bathroom'],
    },
  ],
  'high-flexibility': [
    { start: '07:00', end: '09:00', occupancyFactor: 0.8, occupiedRooms: ['kitchen', 'utility'] },
    {
      start: '17:30',
      end: '23:00',
      occupancyFactor: 1.0,
      occupiedRooms: ['living_room', 'kitchen', 'bedrooms'],
    },
  ],
};

export function createHouseholdPreset(preset: HouseholdPresetName): Household {
  const powerScale = preset === 'economical' ? 0.75 : preset === 'high-consumption' ? 1.35 : 1.0;

  const scaledBase: Appliance[] = CORE_APPLIANCE_CATALOGUE.map((app) => {
    if (preset === 'economical' && app.id === 'ac') {
      return {
        ...app,
        rated_power_w: 850,
        schedule: { start: '14:30', end: '16:30' },
      };
    }
    if (preset === 'high-consumption' && app.id === 'ac') {
      return {
        ...app,
        rated_power_w: 1800,
        schedule: { start: '12:00', end: '21:00' },
      };
    }
    if (preset === 'high-flexibility' && app.profile === 'schedule' && app.id === 'ac') {
      return {
        ...app,
        priority: 'flexible',
        profile: 'flexible_window',
        schedule: undefined,
        flexibility: {
          earliest: '10:00',
          latest: '20:00',
          duration_minutes: 180,
          non_interruptible: false,
        },
      };
    }
    return {
      ...app,
      rated_power_w: Math.round(app.rated_power_w * (app.priority === 'critical' ? 1 : powerScale)),
    };
  });

  if (preset === 'high-consumption') {
    scaledBase.push({
      id: 'oven',
      name: 'Electric oven',
      room: 'kitchen',
      rated_power_w: 2200,
      priority: 'discretionary',
      controllable: true,
      profile: 'schedule',
      schedule: { start: '19:00', end: '20:30' },
    });
  }

  return {
    preset,
    rooms: DEFAULT_ROOMS,
    appliances: scaledBase,
  };
}

/** Builds a shared 1-to-1 engine/3D entity and mesh identifier map (FR-LOD-01). */
export function buildHouseTwinBinding(household: Household): HouseTwinBinding {
  const roomIds = new Set<string>();
  const roomChildren = new Map<string, string[]>();
  for (const room of household.rooms) {
    if (roomIds.has(room.id)) {
      throw new Error(`duplicate household room id "${room.id}"`);
    }
    roomIds.add(room.id);
    roomChildren.set(room.id, []);
  }

  const entityByMeshId: Record<string, string> = {};
  const applianceIds = new Set<string>();
  const appliances: ApplianceTwinEntity[] = household.appliances.map((app) => {
    if (applianceIds.has(app.id)) {
      throw new Error(`duplicate appliance id "${app.id}"`);
    }
    if (!roomIds.has(app.room)) {
      throw new Error(`appliance "${app.id}" references missing room "${app.room}"`);
    }
    applianceIds.add(app.id);
    const entityId = `appliance:${app.id}`;
    const meshId = `mesh-appliance-${app.id}`;
    roomChildren.get(app.room)!.push(entityId);
    entityByMeshId[meshId] = entityId;
    return {
      entityId,
      meshId,
      applianceId: app.id,
      roomEntityId: `room:${app.room}`,
      roomId: app.room,
      name: app.name,
      ratedPowerWatts: watts(app.rated_power_w),
      hilTier: classifyApplianceTier(app).hilTier,
    };
  });

  const rooms: RoomTwinEntity[] = household.rooms.map((room) => {
    const entityId = `room:${room.id}`;
    const meshId = `mesh-room-${room.id}`;
    entityByMeshId[meshId] = entityId;
    return {
      entityId,
      meshId,
      roomId: room.id,
      name: room.name,
      type: room.type,
      applianceEntityIds: roomChildren.get(room.id)!,
    };
  });

  return {
    preset: household.preset,
    rooms,
    appliances,
    occupancySchedule: DEFAULT_OCCUPANCY[household.preset],
    entityByMeshId,
  };
}

export function parseClockMinutes(hhmm: string): number {
  const parts = hhmm.split(':');
  if (parts.length !== 2) throw new RangeError(`invalid HH:MM clock string "${hhmm}"`);
  const hours = Number(parts[0]);
  const minutes = Number(parts[1]);
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    throw new RangeError(`invalid HH:MM clock value "${hhmm}"`);
  }
  return hours * 60 + minutes;
}

export function isMinuteInWindow(minuteOfDay: number, window: TimeWindow): boolean {
  const start = parseClockMinutes(window.start);
  const end = parseClockMinutes(window.end);
  if (start === end) return true;
  if (start < end) return minuteOfDay >= start && minuteOfDay < end;
  return minuteOfDay >= start || minuteOfDay < end;
}

/** Derives cycle duration, step count, and energy per cycle from appliance specs (FR-LOD-02). */
export function deriveApplianceCycleSpec(
  appliance: Appliance,
  timestepMinutes: TimestepMinutes,
): ApplianceCycleSpec {
  let durationMinutes: number = timestepMinutes;
  if (appliance.profile === 'flexible_window' && appliance.flexibility) {
    durationMinutes = appliance.flexibility.duration_minutes;
  } else if (appliance.profile === 'schedule' && appliance.schedule) {
    const start = parseClockMinutes(appliance.schedule.start);
    const end = parseClockMinutes(appliance.schedule.end);
    durationMinutes = start < end ? end - start : 1440 - start + end;
  } else if (appliance.profile === 'always_on' || appliance.profile === 'duty_cycle') {
    durationMinutes = 1440;
  }

  const effectiveDuty = appliance.profile === 'duty_cycle' ? (appliance.duty_cycle ?? 1) : 1;
  const cycleStepCount = Math.max(1, Math.ceil(durationMinutes / timestepMinutes));
  const cycleEnergyWh = wattHours(appliance.rated_power_w * effectiveDuty * (durationMinutes / 60));
  return {
    applianceId: appliance.id,
    cycleDurationMinutes: durationMinutes,
    cycleStepCount,
    cycleEnergyWh,
    cycleEnergyKwh: kilowattHoursFromWattHours(cycleEnergyWh),
    nonInterruptible: Boolean(appliance.flexibility?.non_interruptible),
  };
}

function splitMix64Next(stateRef: { value: bigint }): number {
  stateRef.value = (stateRef.value + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
  let z = stateRef.value;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
  z = z ^ (z >> 31n);
  return Number(z >> 11n) / Number(1n << 53n);
}

/**
 * Generates deterministic seeded household & per-appliance load traces over any StepGrid.
 * Per-appliance power sums identically to household total at every step (FR-LOD-04).
 */
export function simulateHouseholdLoadTrace(
  household: Household,
  grid: StepGrid,
  siteTimezone: string,
  seed: number,
): HouseholdLoadTrace {
  if (!Number.isSafeInteger(seed) || seed < 0) {
    throw new RangeError(`seed must be a non-negative safe integer, received ${seed}`);
  }
  buildHouseTwinBinding(household);
  const rng = { value: BigInt(seed) };

  const flexibleRunSteps = new Map<string, Set<number>>();
  for (const app of household.appliances) {
    if (app.profile === 'flexible_window' && app.flexibility) {
      const startSet = new Set<number>();
      const neededSteps = Math.max(
        1,
        Math.ceil(app.flexibility.duration_minutes / grid.timestepMinutes),
      );
      const candidateSteps: number[] = [];
      for (let i = 0; i < grid.stepCount; i += 1) {
        const local = zonedParts(stepAt(grid, i).start, siteTimezone);
        if (
          isMinuteInWindow(local.hour * 60 + local.minute, {
            start: app.flexibility.earliest,
            end: app.flexibility.latest,
          })
        ) {
          candidateSteps.push(i);
        }
      }
      if (candidateSteps.length > 0) {
        const maxOffset = Math.max(0, candidateSteps.length - neededSteps);
        const pick = Math.floor(splitMix64Next(rng) * (maxOffset + 1));
        for (let k = pick; k < Math.min(candidateSteps.length, pick + neededSteps); k += 1) {
          startSet.add(candidateSteps[k]!);
        }
      }
      flexibleRunSteps.set(app.id, startSet);
    }
  }

  const runningWhById = new Map<string, number>();
  const activeStepCountById = new Map<string, number>();
  for (const app of household.appliances) {
    runningWhById.set(app.id, 0);
    activeStepCountById.set(app.id, 0);
  }

  const steps: HouseholdStepTrace[] = [];
  let totalHouseholdWhNum = 0;

  for (let i = 0; i < grid.stepCount; i += 1) {
    const step = stepAt(grid, i);
    const local = zonedParts(step.start, siteTimezone);
    const minuteOfDay = local.hour * 60 + local.minute;
    let stepPowerSumW = 0;
    let stepEnergySumWh = 0;
    const perAppliance: ApplianceStepLoad[] = [];

    for (const app of household.appliances) {
      const jitter = splitMix64Next(rng);
      let active = false;
      let effectivePowerW = 0;

      if (app.profile === 'always_on') {
        active = true;
        effectivePowerW = app.rated_power_w;
      } else if (app.profile === 'duty_cycle') {
        const duty = app.duty_cycle ?? 0.35;
        active = true;
        const modulation = 0.85 + 0.3 * jitter;
        effectivePowerW = app.rated_power_w * duty * modulation;
      } else if (app.profile === 'schedule' && app.schedule) {
        active = isMinuteInWindow(minuteOfDay, app.schedule);
        effectivePowerW = active ? app.rated_power_w : 0;
      } else if (app.profile === 'flexible_window') {
        active = flexibleRunSteps.get(app.id)?.has(i) ?? false;
        effectivePowerW = active ? app.rated_power_w : 0;
      }

      const energy = intervalWattHours(watts(effectivePowerW), step.durationMinutes);
      stepPowerSumW += effectivePowerW;
      stepEnergySumWh += energy;
      runningWhById.set(app.id, runningWhById.get(app.id)! + energy);
      if (active) activeStepCountById.set(app.id, activeStepCountById.get(app.id)! + 1);

      perAppliance.push({
        applianceId: app.id,
        scheduledActive: active,
        powerWatts: watts(effectivePowerW),
        energyWh: energy,
      });
    }

    totalHouseholdWhNum += stepEnergySumWh;
    steps.push({
      stepIndex: i,
      totalLoadWatts: watts(stepPowerSumW),
      totalEnergyWh: addWattHours(intervalWattHours(watts(0), 0), stepEnergySumWh as WattHours),
      perAppliance,
    });
  }

  const totalsByAppliance: ApplianceEnergyTotal[] = household.appliances.map((app) => {
    const wh = addWattHours(
      intervalWattHours(watts(0), 0),
      runningWhById.get(app.id)! as WattHours,
    );
    return {
      applianceId: app.id,
      name: app.name,
      roomId: app.room,
      hilTier: classifyApplianceTier(app).hilTier,
      totalEnergyWh: wh,
      totalEnergyKwh: kilowattHoursFromWattHours(wh),
      activeSteps: activeStepCountById.get(app.id)!,
    };
  });

  const totalHouseholdEnergyWh = addWattHours(
    intervalWattHours(watts(0), 0),
    totalHouseholdWhNum as WattHours,
  );
  return {
    preset: household.preset,
    seed,
    stepCount: grid.stepCount,
    steps,
    totalsByAppliance,
    totalHouseholdEnergyWh,
    totalHouseholdEnergyKwh: kilowattHoursFromWattHours(totalHouseholdEnergyWh),
  };
}

export function createDailyStepGridForScenario(
  startIso: string,
  timestepMinutes: TimestepMinutes,
  horizonHours = 24,
): StepGrid {
  return createStepGrid(parseInstant(startIso), timestepMinutes, horizonHours * 60);
}
