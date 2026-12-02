/**
 * Relational rules JSON Schema cannot express.
 *
 * Each one describes a state that is internally contradictory rather than
 * merely out of range: a usable window that runs backwards, a load assigned to
 * a room that does not exist, a job longer than the window reserved for it.
 * These run only after the schema has accepted the document, so every value
 * here is the type the `Scenario` interface declares.
 */

import type { ConfigIssue } from './issues.ts';
import { describeValue } from './issues.ts';
import type { Scenario } from './scenario.ts';
import type { Instant } from '../time/instant.ts';
import { parseInstant } from '../time/instant.ts';
import { formatZonedInstant, isTimeZone, zoneOffsetMinutes } from '../time/zone.ts';

const toMinutes = (clock: string): number => {
  const [hours = '0', minutes = '0'] = clock.split(':');
  return Number(hours) * 60 + Number(minutes);
};

/** The offset written in an ISO instant, in minutes east of UTC. */
const writtenOffsetMinutes = (text: string): number => {
  const match = /(Z|([+-])(\d{2}):(\d{2}))$/.exec(text);
  if (!match || match[1] === 'Z') return 0;
  const hours = Number(match[3]);
  const minutes = Number(match[4]);
  return (match[2] === '-' ? -1 : 1) * (hours * 60 + minutes);
};

const offsetLabel = (minutes: number): string => {
  if (minutes === 0) return 'Z';
  const sign = minutes < 0 ? '-' : '+';
  const absolute = Math.abs(minutes);
  return `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
};

/**
 * A timestamp is only a timezone-aware instant if its zone exists and the
 * offset it carries is the offset that zone had at that moment. A wrong offset
 * still names an instant, but not the local time the author meant.
 */
function checkSiteTime(scenario: Scenario, issues: ConfigIssue[]): void {
  const { timezone } = scenario.site;
  if (!isTimeZone(timezone)) {
    issues.push({
      layer: 'scenario',
      path: 'site.timezone',
      code: 'relation.timezone',
      message: 'is not an IANA timezone this runtime knows',
      received: describeValue(timezone),
      expected: 'an IANA identifier such as "Africa/Tunis"',
      hint: 'the site zone is the only zone a run displays; an abbreviation such as CET or a city name is not an identifier',
    });
    return;
  }

  const written = scenario.simulation.start;
  let start: Instant;
  try {
    start = parseInstant(written);
  } catch (error) {
    issues.push({
      layer: 'scenario',
      path: 'simulation.start',
      code: 'relation.start-instant',
      message: 'is not an instant the engine can read',
      received: describeValue(written),
      expected:
        'an ISO 8601 instant with an explicit offset, for example 2026-06-21T00:00:00+01:00',
      hint: error instanceof Error ? error.message : 'append Z or a numeric offset',
    });
    return;
  }

  const declared = writtenOffsetMinutes(written);
  const actual = zoneOffsetMinutes(start, timezone);
  if (declared !== actual) {
    issues.push({
      layer: 'scenario',
      path: 'simulation.start',
      code: 'relation.start-offset',
      message: "does not carry the site timezone's offset at that instant",
      received: describeValue(written),
      expected: `an instant with offset ${offsetLabel(actual)} for ${timezone}, for example ${formatZonedInstant(start, timezone)}`,
      hint: 'the written offset and the site timezone must agree, or the run starts at a local time nobody intended',
    });
  }
}

function checkBatteryConfiguration(scenario: Scenario, issues: ConfigIssue[]): void {
  const {
    min_soc: min,
    max_soc: max,
    initial_soc: initial,
    nominal_capacity_kwh: nominalKwh,
    usable_capacity_kwh: usableKwh,
    degradation,
  } = scenario.battery;

  if (min >= max) {
    issues.push({
      layer: 'scenario',
      path: 'battery.min_soc',
      code: 'relation.soc-window',
      message: 'is not below battery.max_soc, so the usable window is empty',
      received: `${min} and ${max}`,
      expected: `a min_soc below max_soc, for example 0.10 against 0.95`,
      hint: 'a battery cannot charge into a window that runs backwards; raise max_soc or lower min_soc',
    });
  } else {
    const windowCapacityKwh = nominalKwh * (max - min);
    let usableValid = true;
    if (usableKwh !== undefined) {
      if (usableKwh > nominalKwh) {
        usableValid = false;
        issues.push({
          layer: 'scenario',
          path: 'battery.usable_capacity_kwh',
          code: 'relation.battery-usable-capacity',
          message: 'exceeds battery.nominal_capacity_kwh',
          received: `${usableKwh} > ${nominalKwh}`,
          expected: `a usable capacity at most nominal_capacity_kwh (${nominalKwh} kWh)`,
          hint: 'usable capacity cannot exceed the nameplate capacity of the battery bank',
        });
      } else if (usableKwh > windowCapacityKwh + 1e-6) {
        usableValid = false;
        issues.push({
          layer: 'scenario',
          path: 'battery.usable_capacity_kwh',
          code: 'relation.battery-usable-window',
          message: 'exceeds the energy span of the configured [min_soc, max_soc] window',
          received: `${usableKwh} kWh against ${windowCapacityKwh.toFixed(4)} kWh`,
          expected: `at most ${windowCapacityKwh.toFixed(4)} kWh (${nominalKwh} kWh × (${max} − ${min}))`,
          hint: 'lower usable_capacity_kwh or widen [min_soc, max_soc] so the capacity and SOC window agree',
        });
      }
    }

    const rawEffectiveMax =
      usableValid && usableKwh !== undefined ? Math.min(max, min + usableKwh / nominalKwh) : max;
    const effectiveMax = rawEffectiveMax >= max - 1e-12 ? max : rawEffectiveMax;
    const upperTol = usableValid && usableKwh !== undefined ? 1e-12 : 0;

    if (initial < min || initial > effectiveMax + upperTol) {
      const cappedByUsable =
        usableValid && usableKwh !== undefined && effectiveMax < max && initial <= max;
      issues.push({
        layer: 'scenario',
        path: 'battery.initial_soc',
        code: 'relation.soc-start',
        message: cappedByUsable
          ? 'exceeds the effective maximum SOC implied by battery.usable_capacity_kwh'
          : 'starts the run outside the usable window',
        received: describeValue(initial),
        expected: cappedByUsable
          ? `a value between min_soc (${min}) and effective max_soc (${Number(effectiveMax.toFixed(6))}) for ${usableKwh} kWh usable capacity`
          : `a value between min_soc (${min}) and max_soc (${max})`,
        hint: cappedByUsable
          ? 'lower initial_soc or raise usable_capacity_kwh so stored energy above min_soc never exceeds usable_capacity_kwh'
          : 'state of charge is a fraction in [0, 1]; the run cannot begin at a level the controller must never leave',
      });
    }

    for (const [policyName, policy] of [
      ['baseline', scenario.policies.baseline],
      ['scheduler', scenario.policies.scheduler],
    ] as const) {
      if (policy.reserve_soc < min || policy.reserve_soc > effectiveMax + upperTol) {
        issues.push({
          layer: 'scenario',
          path: `policies.${policyName}.reserve_soc`,
          code: 'relation.policy-reserve-soc',
          message: 'lies outside the battery usable [min_soc, max_soc] window',
          received: describeValue(policy.reserve_soc),
          expected:
            usableValid && usableKwh !== undefined && effectiveMax < max
              ? `a reserve SOC between ${min} and ${Number(effectiveMax.toFixed(6))}`
              : `a reserve SOC between ${min} and ${max}`,
          hint: 'keep reserve_soc inside the effective usable battery SOC window so the policy target is reachable',
        });
      }
    }
  }

  if (degradation.annual_capacity_fade >= 1) {
    issues.push({
      layer: 'scenario',
      path: 'battery.degradation.annual_capacity_fade',
      code: 'relation.battery-degradation-fade',
      message: 'implies 100% or greater annual capacity loss',
      received: describeValue(degradation.annual_capacity_fade),
      expected: 'a fraction strictly below 1 (for example 0.02 for 2%/year)',
      hint: 'lower annual_capacity_fade below 1 so remaining capacity stays positive',
    });
  } else if (degradation.enabled && degradation.annual_capacity_fade <= 0) {
    issues.push({
      layer: 'scenario',
      path: 'battery.degradation.annual_capacity_fade',
      code: 'relation.battery-degradation-fade',
      message: 'must be positive when battery.degradation.enabled is true',
      received: describeValue(degradation.annual_capacity_fade),
      expected: 'a positive annual fade fraction below 1, or set degradation.enabled to false',
      hint: 'set annual_capacity_fade > 0 (e.g. 0.02) or disable the optional degradation proxy',
    });
  }
}

function checkShadingProfile(scenario: Scenario, issues: ConfigIssue[]): void {
  const windows = scenario.pv.shading_profile?.windows ?? [];
  const segments: { start: number; end: number; index: number }[] = [];

  windows.forEach((window, index) => {
    const start = toMinutes(window.start);
    const end = toMinutes(window.end);
    const path = `pv.shading_profile.windows[${index}]`;
    if (start === end) {
      issues.push({
        layer: 'scenario',
        path,
        code: 'relation.shading-window',
        message: 'has the same start and end, so its daily duration is ambiguous',
        received: `${window.start}–${window.end}`,
        expected: 'a non-empty daily interval with different start and end times',
        hint: 'use distinct site-local times; an interval may cross midnight',
      });
      return;
    }

    if (start < end) {
      segments.push({ start, end, index });
    } else {
      segments.push({ start, end: 1440, index }, { start: 0, end, index });
    }
  });

  const reportedPairs = new Set<string>();
  for (let left = 0; left < segments.length; left += 1) {
    const a = segments[left];
    if (!a) continue;
    for (let right = left + 1; right < segments.length; right += 1) {
      const b = segments[right];
      if (!b || a.index === b.index || Math.max(a.start, b.start) >= Math.min(a.end, b.end)) {
        continue;
      }
      const pair = `${a.index}:${b.index}`;
      if (reportedPairs.has(pair)) continue;
      reportedPairs.add(pair);
      issues.push({
        layer: 'scenario',
        path: `pv.shading_profile.windows[${b.index}]`,
        code: 'relation.shading-window-overlap',
        message: `overlaps shading window ${a.index}`,
        received: `${windows[b.index]?.start ?? ''}–${windows[b.index]?.end ?? ''}`,
        expected: 'windows that do not overlap within a repeating site-local day',
        hint: 'merge overlapping periods and assign one shading loss to the merged interval',
      });
      break;
    }
  }
}

function checkHousehold(scenario: Scenario, issues: ConfigIssue[]): void {
  const { rooms, appliances } = scenario.household;

  const roomIds = new Set<string>();
  rooms.forEach((room, index) => {
    if (roomIds.has(room.id)) {
      issues.push({
        layer: 'scenario',
        path: `household.rooms[${index}].id`,
        code: 'relation.room-id',
        message: 'is used by more than one room',
        received: describeValue(room.id),
        expected: 'a room id that appears once',
        hint: 'events, annotations and the twin refer to rooms by id, so ids must be unambiguous',
      });
    }
    roomIds.add(room.id);
  });

  const applianceIds = new Set<string>();
  appliances.forEach((appliance, index) => {
    const path = `household.appliances[${index}]`;
    if (applianceIds.has(appliance.id)) {
      issues.push({
        layer: 'scenario',
        path: `${path}.id`,
        code: 'relation.appliance-id',
        message: 'is used by more than one appliance',
        received: describeValue(appliance.id),
        expected: 'an appliance id that appears once',
        hint: 'shed decisions and timeline events name the appliance by id',
      });
    }
    applianceIds.add(appliance.id);

    if (!roomIds.has(appliance.room)) {
      issues.push({
        layer: 'scenario',
        path: `${path}.room`,
        code: 'relation.room-reference',
        message: 'names a room that household.rooms does not declare',
        received: describeValue(appliance.room),
        expected: `one of ${[...roomIds].join(', ')}`,
        hint: 'every load belongs to a room; add the room or correct the reference',
      });
    }

    const window = appliance.flexibility;
    if (window) {
      const span = (toMinutes(window.latest) - toMinutes(window.earliest) + 1440) % 1440;
      if (window.duration_minutes > span) {
        issues.push({
          layer: 'scenario',
          path: `${path}.flexibility.duration_minutes`,
          code: 'relation.flexibility-window',
          message: 'is longer than the window it has to run in',
          received: `${window.duration_minutes} min in a ${span} min window`,
          expected: `at most ${span} minutes between ${window.earliest} and ${window.latest}`,
          hint: 'a task that cannot finish inside its window is not flexible, it is unschedulable',
        });
      }
    }
  });
}

function checkTariffBands(scenario: Scenario, issues: ConfigIssue[]): void {
  const bands = scenario.tariff.import_bands;
  let previous = 0;
  let openEndedSeen = false;
  bands.forEach((band, index) => {
    const path = `tariff.import_bands[${index}].up_to_kwh_per_month`;
    if (band.up_to_kwh_per_month === null) {
      if (index !== bands.length - 1) {
        issues.push({
          layer: 'scenario',
          path,
          code: 'relation.tariff-bands',
          message: 'is open-ended but is not the last band',
          received: 'null',
          expected: 'an increasing monthly limit, with null only on the final band',
          hint: 'bands are read in order; an open-ended band before the last one makes the rest unreachable',
        });
      }
      openEndedSeen = true;
      return;
    }
    if (openEndedSeen || band.up_to_kwh_per_month <= previous) {
      issues.push({
        layer: 'scenario',
        path,
        code: 'relation.tariff-bands',
        message: 'does not increase from the band before it',
        received: describeValue(band.up_to_kwh_per_month),
        expected: `a monthly limit above ${previous} kWh`,
        hint: 'tariff bands are cumulative thresholds; they must ascend and be closed by one open-ended band',
      });
    }
    previous = band.up_to_kwh_per_month;
  });
}

function checkTracker(scenario: Scenario, issues: ConfigIssue[]): void {
  const { tracker } = scenario.pv;
  const mode = tracker.mounting_mode;
  if (!tracker.enabled) {
    if (mode !== undefined && mode !== 'fixed') {
      issues.push({
        layer: 'scenario',
        path: 'pv.tracker.mounting_mode',
        code: 'relation.tracker-mode',
        message: 'requires tracking to be enabled when mounting_mode is not fixed',
        received: describeValue(mode),
        expected: '"fixed" when pv.tracker.enabled is false',
        hint: 'set pv.tracker.enabled to true and axes to 1 or 2, or use mounting_mode "fixed"',
      });
    }
    return;
  }

  if (mode === 'fixed') {
    issues.push({
      layer: 'scenario',
      path: 'pv.tracker.mounting_mode',
      code: 'relation.tracker-mode',
      message: 'contradicts pv.tracker.enabled because mounting_mode is fixed',
      received: describeValue(mode),
      expected: '"single_axis_roof" or "dual_axis_ground"',
      hint: 'set mounting_mode to "single_axis_roof" for 1 axis or "dual_axis_ground" for 2 axes',
    });
  } else if (mode === 'single_axis_roof' && tracker.axes !== 1) {
    issues.push({
      layer: 'scenario',
      path: 'pv.tracker.axes',
      code: 'relation.tracker-axes',
      message: 'must equal 1 for single_axis_roof mounting_mode',
      received: describeValue(tracker.axes),
      expected: '1',
      hint: 'use axes: 1 with single_axis_roof, or switch mounting_mode to dual_axis_ground',
    });
  } else if (mode === 'dual_axis_ground' && tracker.axes !== 2) {
    issues.push({
      layer: 'scenario',
      path: 'pv.tracker.axes',
      code: 'relation.tracker-axes',
      message: 'must equal 2 for dual_axis_ground mounting_mode',
      received: describeValue(tracker.axes),
      expected: '2',
      hint: 'use axes: 2 with dual_axis_ground, or switch mounting_mode to single_axis_roof',
    });
  }

  if (
    tracker.min_tilt_deg !== undefined &&
    tracker.max_tilt_deg !== undefined &&
    tracker.min_tilt_deg > tracker.max_tilt_deg
  ) {
    issues.push({
      layer: 'scenario',
      path: 'pv.tracker.min_tilt_deg',
      code: 'relation.tracker-tilt-limits',
      message: 'exceeds pv.tracker.max_tilt_deg',
      received: `${tracker.min_tilt_deg} > ${tracker.max_tilt_deg}`,
      expected: 'min_tilt_deg <= max_tilt_deg',
      hint: 'lower min_tilt_deg or raise max_tilt_deg so the mechanical tilt window is non-empty',
    });
  }

  if (
    tracker.min_azimuth_deg !== undefined &&
    tracker.max_azimuth_deg !== undefined &&
    tracker.min_azimuth_deg > tracker.max_azimuth_deg
  ) {
    issues.push({
      layer: 'scenario',
      path: 'pv.tracker.min_azimuth_deg',
      code: 'relation.tracker-azimuth-limits',
      message: 'exceeds pv.tracker.max_azimuth_deg',
      received: `${tracker.min_azimuth_deg} > ${tracker.max_azimuth_deg}`,
      expected: 'min_azimuth_deg <= max_azimuth_deg',
      hint: 'lower min_azimuth_deg or raise max_azimuth_deg so the azimuth window is non-empty',
    });
  }
}

function checkGridConfiguration(scenario: Scenario, issues: ConfigIssue[]): void {
  const { mode, grid } = scenario;
  if (mode === 'off_grid') {
    if (grid.import_limit_kw !== 0) {
      issues.push({
        layer: 'scenario',
        path: 'grid.import_limit_kw',
        code: 'relation.offgrid-limit',
        message: 'must be 0 kW when mode is off_grid',
        received: describeValue(grid.import_limit_kw),
        expected: '0',
        hint: 'an off-grid scenario exchanges no power with a utility grid; set import_limit_kw to 0 or switch mode to grid_connected',
      });
    }
    if (grid.export_limit_kw !== 0) {
      issues.push({
        layer: 'scenario',
        path: 'grid.export_limit_kw',
        code: 'relation.offgrid-limit',
        message: 'must be 0 kW when mode is off_grid',
        received: describeValue(grid.export_limit_kw),
        expected: '0',
        hint: 'an off-grid scenario exports no power to a utility grid; set export_limit_kw to 0 or switch mode to grid_connected',
      });
    }
  }

  grid.outages.forEach((outage, index) => {
    const basePath = `grid.outages[${index}]`;
    let start: Instant;
    let end: Instant;
    try {
      start = parseInstant(outage.start);
    } catch (error) {
      issues.push({
        layer: 'scenario',
        path: `${basePath}.start`,
        code: 'relation.grid-outage-instant',
        message: 'is not a valid ISO 8601 instant with explicit timezone offset',
        received: describeValue(outage.start),
        expected: 'an ISO 8601 instant with Z or ±hh:mm offset',
        hint: error instanceof Error ? error.message : 'append Z or a numeric offset',
      });
      return;
    }
    try {
      end = parseInstant(outage.end);
    } catch (error) {
      issues.push({
        layer: 'scenario',
        path: `${basePath}.end`,
        code: 'relation.grid-outage-instant',
        message: 'is not a valid ISO 8601 instant with explicit timezone offset',
        received: describeValue(outage.end),
        expected: 'an ISO 8601 instant with Z or ±hh:mm offset',
        hint: error instanceof Error ? error.message : 'append Z or a numeric offset',
      });
      return;
    }
    if (start >= end) {
      issues.push({
        layer: 'scenario',
        path: `${basePath}.end`,
        code: 'relation.grid-outage-window',
        message: 'is not after grid.outages start, so the outage window is empty or inverted',
        received: `${outage.start} – ${outage.end}`,
        expected: `an instant strictly after ${outage.start}`,
        hint: 'set outage end later than outage start so the islanded interval has positive duration',
      });
    }
  });
}

/** Returns every relational problem; an empty array means the document is coherent. */
export function checkScenarioInvariants(scenario: Scenario): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  if (!Number.isSafeInteger(scenario.simulation.seed) || scenario.simulation.seed < 0) {
    issues.push({
      layer: 'scenario',
      path: 'simulation.seed',
      code: 'relation.seed-range',
      message: 'must be a non-negative safe integer so distinct seeds remain distinct at runtime',
      received: describeValue(scenario.simulation.seed),
      expected: 'an integer from 0 through 9007199254740991',
      hint: 'choose a non-negative integer no greater than Number.MAX_SAFE_INTEGER',
    });
  }
  checkSiteTime(scenario, issues);
  checkBatteryConfiguration(scenario, issues);
  checkGridConfiguration(scenario, issues);
  checkShadingProfile(scenario, issues);
  checkTracker(scenario, issues);
  checkHousehold(scenario, issues);
  checkTariffBands(scenario, issues);
  return issues;
}
