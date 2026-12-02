import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  calculateGridExchange,
  checkScenarioInvariants,
  createEventJournal,
  createGridModel,
  createStepGrid,
  evaluateTariffCosts,
  initialGridStatus,
  parseInstant,
  stepAt,
  transitionGridOutageEvent,
  wattHours,
  watts,
} from '../index.ts';
import type { Scenario, Tariff } from '../index.ts';

const SCENARIOS = fileURLToPath(new URL('../../../../scenarios', import.meta.url));
const readScenario = (name: string): Scenario =>
  JSON.parse(readFileSync(join(SCENARIOS, name), 'utf8')) as Scenario;

describe('grid exchange, outages and unverified tariff gating (04.4)', () => {
  it('enforces import/export power limits and off-grid zero-exchange isolation', () => {
    const typical = readScenario('tunis-typical-v1.json');
    const offgrid = readScenario('tunis-offgrid-v1.json');
    const grid = createStepGrid(parseInstant(typical.simulation.start), 15, 60);
    const step = stepAt(grid, 0);

    const connected = createGridModel('grid_connected');
    const imported = connected.settle({
      connection: typical.grid,
      step,
      requestedImportPower: watts(8000),
      requestedExportPower: watts(0),
    });
    expect(imported.gridImport).toBeCloseTo(1500, 9);
    expect(imported.gridExport).toBe(0);

    const exported = calculateGridExchange({
      connection: typical.grid,
      step,
      mode: 'grid_connected',
      requestedImportPower: watts(0),
      requestedExportPower: watts(5000),
    });
    expect(exported.clampedByExportLimit).toBe(true);
    expect(exported.gridExport).toBeCloseTo(750, 9);
    expect(exported.curtailedExportEnergy).toBeCloseTo(500, 9);

    const offgridSettled = calculateGridExchange({
      connection: offgrid.grid,
      step,
      mode: offgrid.mode,
      requestedImportPower: watts(1500),
      requestedExportPower: watts(0),
    });
    expect(offgridSettled.status.state).toBe('islanded');
    expect(offgridSettled.gridImport).toBe(0);
    expect(offgridSettled.gridExport).toBe(0);

    expect(() =>
      connected.settle({
        connection: typical.grid,
        step,
        requestedImportPower: watts(500),
        requestedExportPower: watts(500),
      }),
    ).toThrow(/simultaneously import and export/i);
  });

  it('islands outage windows with zero exchange and logs deterministic grid-outage/grid-return events', () => {
    const base = readScenario('tunis-typical-v1.json');
    const withOutage: Scenario = {
      ...base,
      grid: {
        ...base.grid,
        outages: [
          {
            start: '2026-06-21T01:00:00+01:00',
            end: '2026-06-21T02:00:00+01:00',
          },
        ],
      },
    };
    expect(checkScenarioInvariants(withOutage)).toEqual([]);

    const grid = createStepGrid(parseInstant(withOutage.simulation.start), 15, 180);
    const journal = createEventJournal(withOutage.id, withOutage.simulation.seed);
    let previousStatus = initialGridStatus(withOutage.mode);

    for (let i = 0; i < grid.stepCount; i += 1) {
      const step = stepAt(grid, i);
      const settled = calculateGridExchange({
        connection: withOutage.grid,
        step,
        mode: withOutage.mode,
        requestedImportPower: watts(2000),
        requestedExportPower: watts(0),
      });
      if (step.index >= 4 && step.index < 8) {
        expect(settled.status.state).toBe('islanded');
        expect(settled.gridImport).toBe(0);
        expect(settled.gridExport).toBe(0);
        expect(settled.unservedImportEnergy).toBeCloseTo(500, 9);
      } else {
        expect(settled.status.state).toBe('connected');
        expect(settled.gridImport).toBeCloseTo(500, 9);
      }

      const event = transitionGridOutageEvent(previousStatus, settled.status, step);
      if (event) {
        journal.append(event);
      }
      previousStatus = settled.status;
    }

    const events = journal.read();
    expect(events).toHaveLength(2);
    expect(events[0]?.kind).toBe('grid-outage');
    expect(events[0]?.stepIndex).toBe(4);
    expect(events[0]?.payload).toEqual({ outageId: 'outage-0', reason: 'scheduled' });
    expect(events[1]?.kind).toBe('grid-return');
    expect(events[1]?.stepIndex).toBe(8);
    expect(events[1]?.payload).toEqual({ outageId: 'outage-0', reason: 'restored' });

    // An outage covering step 0 must also log entry at step 0 and restoration when cleared.
    const step0Outage: Scenario = {
      ...base,
      grid: {
        ...base.grid,
        outages: [
          {
            start: base.simulation.start,
            end: '2026-06-21T01:00:00+01:00',
          },
        ],
      },
    };
    const step0Grid = createStepGrid(parseInstant(step0Outage.simulation.start), 15, 90);
    const step0Journal = createEventJournal(step0Outage.id, step0Outage.simulation.seed);
    let step0Status = initialGridStatus(step0Outage.mode);
    for (let i = 0; i < step0Grid.stepCount; i += 1) {
      const step = stepAt(step0Grid, i);
      const settled = calculateGridExchange({
        connection: step0Outage.grid,
        step,
        mode: step0Outage.mode,
        requestedImportPower: watts(1000),
        requestedExportPower: watts(0),
      });
      const event = transitionGridOutageEvent(step0Status, settled.status, step);
      if (event) step0Journal.append(event);
      step0Status = settled.status;
    }
    expect(step0Journal.read().map((e) => [e.kind, e.stepIndex])).toEqual([
      ['grid-outage', 0],
      ['grid-return', 4],
    ]);
  });

  it('rejects inverted outage windows in scenario invariants', () => {
    const base = readScenario('tunis-typical-v1.json');
    const broken: Scenario = {
      ...base,
      grid: {
        ...base.grid,
        outages: [
          {
            start: '2026-06-21T12:00:00+01:00',
            end: '2026-06-21T11:00:00+01:00',
          },
        ],
      },
    };
    const issues = checkScenarioInvariants(broken);
    expect(issues.some((issue) => issue.path === 'grid.outages[0].end')).toBe(true);
  });

  it('keeps economic metrics disabled when tariff.verified is false and bills verified tiers progressively', () => {
    const typical = readScenario('tunis-typical-v1.json');
    const disabled = evaluateTariffCosts({
      tariff: typical.tariff,
      gridImportEnergy: wattHours(15_000),
      gridExportEnergy: wattHours(4_000),
    });
    expect(disabled.enabled).toBe(false);
    expect(disabled.importCost).toBeNull();
    expect(disabled.exportCompensation).toBeNull();
    expect(disabled.netCost).toBeNull();
    expect(disabled.disabledReason).toContain('FR-GRD-03');

    // FR-GRD-03: unverified tariff must remain disabled even if numeric rates are supplied.
    const unverifiedWithNumbers = evaluateTariffCosts({
      tariff: {
        currency: 'TND',
        verified: false,
        source: 'Unverified draft numbers',
        import_bands: [{ up_to_kwh_per_month: null, price_tnd_per_kwh: 0.25 }],
        fixed_monthly_tnd: 5,
        export_compensation_tnd_per_kwh: 0.08,
      },
      gridImportEnergy: wattHours(25_000),
      gridExportEnergy: wattHours(5_000),
      includeFixedMonthly: true,
    });
    expect(unverifiedWithNumbers.enabled).toBe(false);
    expect(unverifiedWithNumbers.importCost).toBeNull();
    expect(unverifiedWithNumbers.exportCompensation).toBeNull();
    expect(unverifiedWithNumbers.netCost).toBeNull();

    const verifiedFixture: Tariff = {
      currency: 'TND',
      verified: true,
      source: 'Test-only synthetic verified fixture',
      import_bands: [
        { up_to_kwh_per_month: 50, price_tnd_per_kwh: 0.1 },
        { up_to_kwh_per_month: 100, price_tnd_per_kwh: 0.2 },
        { up_to_kwh_per_month: null, price_tnd_per_kwh: 0.3 },
      ],
      fixed_monthly_tnd: 2.5,
      export_compensation_tnd_per_kwh: 0.05,
    };
    const verified = evaluateTariffCosts({
      tariff: verifiedFixture,
      gridImportEnergy: wattHours(40_000),
      gridExportEnergy: wattHours(10_000),
      priorPeriodImportKwh: 30,
      includeFixedMonthly: true,
    });
    expect(verified.enabled).toBe(true);
    if (verified.enabled) {
      // 20 kWh in band 1 (30..50) @ 0.1 + 20 kWh in band 2 (50..70) @ 0.2 = 6.0 TND
      expect(verified.importCost).toBeCloseTo(6.0, 9);
      expect(verified.exportCompensation).toBeCloseTo(0.5, 9);
      expect(verified.fixedMonthlyCharge).toBeCloseTo(2.5, 9);
      expect(verified.netCost).toBeCloseTo(8.0, 9);
    }
  });
});
