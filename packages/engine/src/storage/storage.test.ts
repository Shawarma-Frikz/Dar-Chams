import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  BALANCE_TERMS,
  BALANCE_TOLERANCE_WH,
  DAILY_BALANCE_TOLERANCE_WH,
  addMinutes,
  balanceDay,
  calculateBatteryStep,
  createEventJournal,
  createSimulationClock,
  createStepGrid,
  groupStepsBySiteDay,
  initialGridStatus,
  parseInstant,
  parseOutageWindows,
  resolveBatterySpec,
  settleMicrogridStep,
  stateOfCharge,
  stepAt,
  watts,
} from '../index.ts';
import type { Scenario, Step, StepTerms } from '../index.ts';

const SCENARIOS = fileURLToPath(new URL('../../../../scenarios', import.meta.url));
const readScenario = (name: string): Scenario =>
  JSON.parse(readFileSync(join(SCENARIOS, name), 'utf8')) as Scenario;

const typical = readScenario('tunis-typical-v1.json');
const offgrid = readScenario('tunis-offgrid-v1.json');
const dust = readScenario('tunis-dust-v1.json');
const tracking = readScenario('tunis-tracking-v1.json');

const ALL_SCENARIOS = [typical, offgrid, dust, tracking] as const;

describe('storage & microgrid validation suite (04.5, AC-03)', () => {
  it('handles empty battery night blackout and full battery islanded surplus with zero balance leak', () => {
    const step: Step = {
      index: 0,
      start: parseInstant('2026-06-21T02:00:00+01:00'),
      end: parseInstant('2026-06-21T02:15:00+01:00'),
      durationMinutes: 15,
    };

    // Empty battery + off-grid/outage + night (0 PV) + requested 1000 W load:
    // Standby and load must stay zero when supply is zero, tracking unserved demand separately.
    const nightOutage = settleMicrogridStep({
      step,
      mode: 'off_grid',
      inverter: offgrid.inverter,
      battery: offgrid.battery,
      grid: offgrid.grid,
      stateOfCharge: stateOfCharge(offgrid.battery.min_soc),
      pvDcPower: watts(0),
      loadPower: watts(1000),
      tariff: offgrid.tariff,
    });
    expect(nightOutage.battery.stateOfCharge).toBe(offgrid.battery.min_soc);
    expect(nightOutage.battery.dischargeEnergy).toBe(0);
    expect(nightOutage.grid.gridImport).toBe(0);
    expect(nightOutage.servedLoadEnergy).toBe(0);
    expect(nightOutage.unservedLoadEnergy).toBeCloseTo(250, 9);
    expect(nightOutage.ledger.standbyLoss).toBe(0);
    expect(nightOutage.balance.balanced).toBe(true);
    expect(Math.abs(nightOutage.balance.residualWh)).toBeLessThanOrEqual(BALANCE_TOLERANCE_WH);
    expect(nightOutage.tariff?.enabled).toBe(false);
    expect(nightOutage.tariff?.importCost).toBeNull();

    // Full battery + excess PV above rated AC + islanded outage:
    // Rated clipping AND island curtailment both appear explicitly in clippingLoss and ledger closes.
    const dayStep: Step = {
      index: 12,
      start: parseInstant('2026-06-21T12:00:00+01:00'),
      end: parseInstant('2026-06-21T12:15:00+01:00'),
      durationMinutes: 15,
    };
    const outageScenario: Scenario = {
      ...typical,
      grid: {
        ...typical.grid,
        outages: [
          {
            start: '2026-06-21T11:30:00+01:00',
            end: '2026-06-21T13:30:00+01:00',
          },
        ],
      },
    };
    const fullSurplusOutage = settleMicrogridStep({
      step: dayStep,
      mode: outageScenario.mode,
      inverter: outageScenario.inverter,
      battery: outageScenario.battery,
      grid: outageScenario.grid,
      stateOfCharge: stateOfCharge(outageScenario.battery.max_soc),
      pvDcPower: watts(4500),
      loadPower: watts(500),
      tariff: outageScenario.tariff,
    });
    expect(fullSurplusOutage.grid.status.state).toBe('islanded');
    expect(fullSurplusOutage.grid.gridExport).toBe(0);
    expect(fullSurplusOutage.battery.chargeEnergy).toBe(0);
    expect(fullSurplusOutage.battery.stateOfCharge).toBe(outageScenario.battery.max_soc);
    expect(fullSurplusOutage.inverter.ratedClippingLoss).toBeGreaterThan(0);
    expect(fullSurplusOutage.inverter.curtailedPvEnergy).toBeGreaterThan(0);
    expect(fullSurplusOutage.ledger.clippingLoss).toBeCloseTo(
      fullSurplusOutage.inverter.ratedClippingLoss + fullSurplusOutage.inverter.curtailedPvEnergy,
      9,
    );
    expect(fullSurplusOutage.balance.balanced).toBe(true);
  });

  it('closes multi-day cycling (7 days, 672 steps) with outages, loss accounting, and exact cell conservation', () => {
    const multiDay: Scenario = {
      ...typical,
      simulation: {
        ...typical.simulation,
        horizon_hours: 24 * 7,
      },
      grid: {
        ...typical.grid,
        outages: [
          { start: '2026-06-22T18:00:00+01:00', end: '2026-06-22T22:00:00+01:00' },
          { start: '2026-06-25T11:00:00+01:00', end: '2026-06-25T14:00:00+01:00' },
        ],
      },
    };

    const grid = createStepGrid(
      parseInstant(multiDay.simulation.start),
      multiDay.simulation.timestep_minutes,
      multiDay.simulation.horizon_hours * 60,
    );
    const spec = resolveBatterySpec(multiDay.battery);
    const parsedOutages = parseOutageWindows(multiDay.grid.outages);
    const journal = createEventJournal(multiDay.id, multiDay.simulation.seed);

    let soc = stateOfCharge(multiDay.battery.initial_soc);
    let previousStatus = initialGridStatus(multiDay.mode);
    const ledgers: StepTerms[] = [];
    let totalChargeCellsWh = 0;
    let totalDischargeCellsWh = 0;
    let totalBatteryLossWh = 0;
    let totalConversionLossWh = 0;

    for (let i = 0; i < grid.stepCount; i += 1) {
      const step = stepAt(grid, i);
      const hourOfDay = ((step.index * 15) / 60) % 24;
      const pvDcW =
        hourOfDay >= 6 && hourOfDay <= 18
          ? Math.max(0, Math.sin(((hourOfDay - 6) / 12) * Math.PI) * 3800)
          : 0;
      const loadW = hourOfDay >= 18 && hourOfDay <= 22 ? 2200 : 450;

      const settled = settleMicrogridStep({
        step,
        mode: multiDay.mode,
        inverter: multiDay.inverter,
        battery: multiDay.battery,
        grid: multiDay.grid,
        stateOfCharge: soc,
        pvDcPower: watts(pvDcW),
        loadPower: watts(loadW),
        tariff: multiDay.tariff,
        previousGridStatus: previousStatus,
        batterySpec: spec,
        parsedOutages,
      });

      expect(settled.balance.balanced).toBe(true);
      expect(settled.battery.chargeEnergy === 0 || settled.battery.dischargeEnergy === 0).toBe(
        true,
      );
      if (settled.gridEvent) {
        journal.append(settled.gridEvent);
      }
      previousStatus = settled.grid.status;
      soc = settled.battery.stateOfCharge;
      ledgers.push(settled.ledger);
      totalChargeCellsWh += settled.battery.chargeEnergy;
      totalDischargeCellsWh += settled.battery.dischargeEnergy;
      totalBatteryLossWh += settled.battery.loss;
      totalConversionLossWh += settled.inverter.conversionLoss;
    }

    const daySegments = groupStepsBySiteDay(grid, multiDay.site.timezone);
    expect(daySegments).toHaveLength(7);
    for (const day of daySegments) {
      const dayBalance = balanceDay(ledgers.slice(day.firstIndex, day.lastIndex + 1));
      expect(dayBalance.balanced).toBe(true);
      expect(Math.abs(dayBalance.residualWh)).toBeLessThanOrEqual(DAILY_BALANCE_TOLERANCE_WH);
    }

    const initialStoredWh = spec.nominalCapacityWh * multiDay.battery.initial_soc;
    const finalStoredWh = spec.nominalCapacityWh * soc;
    expect(
      Math.abs(finalStoredWh - initialStoredWh - (totalChargeCellsWh - totalDischargeCellsWh)),
    ).toBeLessThanOrEqual(1e-6);

    expect(totalBatteryLossWh).toBeGreaterThan(0);
    expect(totalConversionLossWh).toBeGreaterThan(0);

    const events = journal.read();
    expect(events.map((e) => e.kind)).toEqual([
      'grid-outage',
      'grid-return',
      'grid-outage',
      'grid-return',
    ]);
  });

  it('satisfies AC-03 and FR-BAT-04 with 0 invariant violations across 50 seeds × 10,000 steps', () => {
    const startMs = parseInstant(typical.simulation.start);
    const dtMinutes = 15;
    const stepMs = dtMinutes * 60_000;
    const precomputedSteps: Step[] = Array.from({ length: 10_000 }, (_, index) => ({
      index,
      start: (startMs + index * stepMs) as Step['start'],
      end: (startMs + (index + 1) * stepMs) as Step['end'],
      durationMinutes: dtMinutes,
    }));

    let violations = 0;
    let outageEvents = 0;
    let returnEvents = 0;
    let chargeSteps = 0;
    let dischargeSteps = 0;
    let minSocHits = 0;
    let maxSocHits = 0;

    for (let seedIndex = 0; seedIndex < 50; seedIndex += 1) {
      const baseScenario = ALL_SCENARIOS[seedIndex % ALL_SCENARIOS.length]!;
      const hasOutage = baseScenario.mode === 'grid_connected' && seedIndex % 2 === 0;
      const outageStartStep = 200 + (seedIndex % 50) * 100;
      const windowKwh =
        baseScenario.battery.nominal_capacity_kwh *
        (baseScenario.battery.max_soc - baseScenario.battery.min_soc);
      const batteryWithOptionalUsable =
        seedIndex % 5 === 0
          ? {
              ...baseScenario.battery,
              usable_capacity_kwh: Number((windowKwh * 0.85).toFixed(4)),
            }
          : baseScenario.battery;
      const scenario: Scenario = {
        ...baseScenario,
        battery: batteryWithOptionalUsable,
        simulation: {
          ...baseScenario.simulation,
          seed: 100_000 + seedIndex,
          horizon_hours: (10_000 * dtMinutes) / 60,
        },
        grid: hasOutage
          ? {
              ...baseScenario.grid,
              outages: [
                {
                  start: new Date(precomputedSteps[outageStartStep]!.start).toISOString(),
                  end: new Date(precomputedSteps[outageStartStep + 24]!.start).toISOString(),
                },
              ],
            }
          : baseScenario.grid,
      };

      const spec = resolveBatterySpec(scenario.battery);
      const parsedOutages = parseOutageWindows(scenario.grid.outages);
      const clock = createSimulationClock(
        {
          ...scenario,
          simulation: { ...scenario.simulation, horizon_hours: 1 },
        },
        { maximumSpeedMultiplier: 1000 },
      );
      clock.reset(scenario.simulation.seed);

      const initialSoc = stateOfCharge(scenario.battery.initial_soc);
      let soc = initialSoc;
      let totalChargeCellsWh = 0;
      let totalDischargeCellsWh = 0;
      let previousGridStatus = initialGridStatus(scenario.mode);

      for (let i = 0; i < 10_000; i += 1) {
        const step = precomputedSteps[i]!;
        const r1 = clock.random();
        const r2 = clock.random();
        const pvDcW = r1 < 0.35 ? 0 : r1 * scenario.pv.installed_dc_kwp * 1400;
        const loadW = r2 * 7000;

        const out = settleMicrogridStep({
          step,
          mode: scenario.mode,
          inverter: scenario.inverter,
          battery: scenario.battery,
          grid: scenario.grid,
          stateOfCharge: soc,
          pvDcPower: watts(pvDcW),
          loadPower: watts(loadW),
          previousGridStatus,
          batterySpec: spec,
          parsedOutages,
        });

        if (
          out.battery.stateOfCharge < spec.minSoc ||
          out.battery.stateOfCharge > spec.effectiveMaxSoc + 1e-12
        ) {
          violations += 1;
        }
        if (out.battery.usableEnergyWh > spec.usableCapacityWh + 1e-6) {
          violations += 1;
        }
        if (
          out.battery.chargePower < 0 ||
          out.battery.chargePower > spec.maxChargePower + 1e-6 ||
          out.battery.dischargePower < 0 ||
          out.battery.dischargePower > spec.maxDischargePower + 1e-6
        ) {
          violations += 1;
        }
        if (out.battery.chargeEnergy > 0 && out.battery.dischargeEnergy > 0) {
          violations += 1;
        }
        if (out.grid.gridImport > 0 && out.grid.gridExport > 0) {
          violations += 1;
        }
        if (
          out.grid.importPower < 0 ||
          out.grid.importPower > out.grid.effectiveImportLimitPower + 1e-6 ||
          out.grid.exportPower < 0 ||
          out.grid.exportPower > out.grid.effectiveExportLimitPower + 1e-6
        ) {
          violations += 1;
        }
        if (!out.balance.balanced) {
          violations += 1;
        }
        for (const term of BALANCE_TERMS) {
          const val = out.ledger[term];
          if (!Number.isFinite(val) || val < 0) {
            violations += 1;
          }
        }
        if (out.gridEvent) {
          const validTransition =
            (out.gridEvent.kind === 'grid-outage' &&
              out.gridEvent.previousState === 'connected' &&
              out.gridEvent.nextState === 'islanded') ||
            (out.gridEvent.kind === 'grid-return' &&
              out.gridEvent.previousState === 'islanded' &&
              out.gridEvent.nextState === 'connected');
          if (!validTransition) {
            violations += 1;
          }
          if (out.gridEvent.kind === 'grid-outage') outageEvents += 1;
          if (out.gridEvent.kind === 'grid-return') returnEvents += 1;
        }

        if (out.battery.mode === 'charging') chargeSteps += 1;
        if (out.battery.mode === 'discharging') dischargeSteps += 1;
        if (Math.abs(out.battery.stateOfCharge - spec.minSoc) <= 1e-9) minSocHits += 1;
        if (Math.abs(out.battery.stateOfCharge - spec.effectiveMaxSoc) <= 1e-9) maxSocHits += 1;

        previousGridStatus = out.grid.status;
        soc = out.battery.stateOfCharge;
        totalChargeCellsWh += out.battery.chargeEnergy;
        totalDischargeCellsWh += out.battery.dischargeEnergy;
      }

      const initialStoredWh = spec.nominalCapacityWh * initialSoc;
      const finalStoredWh = spec.nominalCapacityWh * soc;
      if (
        Math.abs(finalStoredWh - initialStoredWh - (totalChargeCellsWh - totalDischargeCellsWh)) >
        1e-2
      ) {
        violations += 1;
      }
    }

    expect(violations).toBe(0);
    expect(outageEvents).toBeGreaterThan(0);
    expect(returnEvents).toBe(outageEvents);
    expect(chargeSteps).toBeGreaterThan(1000);
    expect(dischargeSteps).toBeGreaterThan(1000);
    expect(minSocHits).toBeGreaterThan(0);
    expect(maxSocHits).toBeGreaterThan(0);
  }, 30_000);

  it('maintains SOC, power, non-negative energy, and ledger closure for arbitrary configurations', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 30, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.05, max: 0.3, noNaN: true }),
        fc.double({ min: 0.6, max: 0.99, noNaN: true }),
        fc.double({ min: 0.6, max: 1.0, noNaN: true }),
        fc.double({ min: 0.5, max: 1.0, noNaN: true }),
        fc.double({ min: 0.5, max: 10, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.5, max: 10, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 12_000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 12_000, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom<'grid_connected' | 'off_grid'>('grid_connected', 'off_grid'),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom(5, 15, 30, 60),
        (
          nominalKwh,
          minSoc,
          maxSoc,
          usableRatio,
          rte,
          maxChargeKw,
          maxDischargeKw,
          pvDcW,
          loadW,
          mode,
          withUsableCap,
          inOutage,
          minutes,
        ) => {
          const windowKwh = nominalKwh * (maxSoc - minSoc);
          const usableKwh = withUsableCap ? windowKwh * usableRatio : undefined;
          const effectiveMaxSoc = withUsableCap
            ? Math.min(maxSoc, minSoc + usableKwh! / nominalKwh)
            : maxSoc;
          const initialSoc = (minSoc + effectiveMaxSoc) / 2;
          const battery: Scenario['battery'] = {
            chemistry: 'lfp',
            nominal_capacity_kwh: nominalKwh,
            ...(usableKwh !== undefined ? { usable_capacity_kwh: usableKwh } : {}),
            initial_soc: initialSoc,
            min_soc: minSoc,
            max_soc: maxSoc,
            max_charge_kw: maxChargeKw,
            max_discharge_kw: maxDischargeKw,
            round_trip_efficiency: rte,
            degradation: { enabled: false, annual_capacity_fade: 0.02 },
          };
          const start = parseInstant('2026-06-21T10:00:00+01:00');
          const end = addMinutes(start, minutes);
          const step: Step = {
            index: 0,
            start,
            end,
            durationMinutes: minutes,
          };
          const grid: Scenario['grid'] =
            mode === 'off_grid'
              ? { import_limit_kw: 0, export_limit_kw: 0, outages: [] }
              : {
                  ...typical.grid,
                  outages: inOutage
                    ? [
                        {
                          start: new Date(start).toISOString(),
                          end: new Date(end).toISOString(),
                        },
                      ]
                    : [],
                };
          const out = settleMicrogridStep({
            step,
            mode,
            inverter: typical.inverter,
            battery,
            grid,
            stateOfCharge: stateOfCharge(initialSoc),
            pvDcPower: watts(pvDcW),
            loadPower: watts(loadW),
          });
          expect(out.balance.balanced).toBe(true);
          expect(out.battery.stateOfCharge).toBeGreaterThanOrEqual(minSoc);
          expect(out.battery.stateOfCharge).toBeLessThanOrEqual(effectiveMaxSoc + 1e-12);
          expect(out.battery.usableEnergyWh).toBeLessThanOrEqual(
            (usableKwh ?? windowKwh) * 1000 + 1e-6,
          );
          expect(out.battery.chargeEnergy === 0 || out.battery.dischargeEnergy === 0).toBe(true);
          expect(out.grid.gridImport === 0 || out.grid.gridExport === 0).toBe(true);
          if (mode === 'off_grid' || inOutage) {
            expect(out.grid.gridImport).toBe(0);
            expect(out.grid.gridExport).toBe(0);
          }
          const directIdle = calculateBatteryStep({
            system: battery,
            step,
            stateOfCharge: out.battery.stateOfCharge,
            requestedChargePower: watts(0),
            requestedDischargePower: watts(0),
          });
          expect(directIdle.stateOfCharge).toBe(out.battery.stateOfCharge);
        },
      ),
      { numRuns: 200 },
    );
  });
});
