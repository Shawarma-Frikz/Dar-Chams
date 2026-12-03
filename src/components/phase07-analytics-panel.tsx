'use client';

/**
 * Phase 07.5 Diagnostics & Paired Analytics Workbench:
 * - "What went wrong" exact kWh loss attribution (cloud, soiling, shading, thermal, clipping, stow)
 * - Strictly observable AC-08 fault-injection precision / recall / latency verification
 * - Manifest-hashed paired Baseline vs Scheduler vs Branch-and-Bound Oracle summary
 */
import { useMemo, useState } from 'react';
import {
  createDailyStepGridForScenario,
  diagnoseScenarioFaults,
  evaluateAnomalyDetectionBenchmark,
  runPairedPolicyComparison,
  stepAt,
  type InjectedFaultGroundTruth,
  type ObservableDiagnosticStep,
  type Scenario,
} from '@dar-chams/engine';

interface Props {
  readonly scenarios: readonly Scenario[];
}

function runSampleAnomalyBenchmark() {
  const grid = createDailyStepGridForScenario('2026-06-21T00:00:00+01:00', 15, 24);
  const nominal = (): ObservableDiagnosticStep[] =>
    Array.from({ length: grid.stepCount }, (_, i) => {
      const s = stepAt(grid, i);
      const pv = i >= 24 && i <= 72 ? Math.sin(((i - 24) / 48) * Math.PI) * 2400 : 0;
      const load = 350 + (i >= 32 && i <= 88 ? 450 : 0);
      return {
        stepIndex: i,
        start: s.start,
        end: s.end,
        expectedPvAcWatts: pv,
        observedPvAcWatts: pv,
        expectedLoadWatts: load,
        observedLoadWatts: load,
        expectedSoc: 0.55,
        observedSoc: 0.55,
        expectedTrackerTiltDeg: pv > 0 ? 35 : 0,
        observedTrackerTiltDeg: pv > 0 ? 35 : 0,
        trackerWindStowed: false,
      };
    });

  const ep1 = nominal().map((s) =>
    s.stepIndex >= 36 && s.stepIndex <= 52
      ? { ...s, observedPvAcWatts: s.expectedPvAcWatts * 0.55 }
      : s,
  );
  const gt1: InjectedFaultGroundTruth[] = [
    { faultType: 'pv_underproduction', startStepIndex: 36, endStepIndex: 52, timestepMinutes: 15 },
  ];

  const ep2 = nominal().map((s) => {
    let next = { ...s };
    if (s.stepIndex >= 40 && s.stepIndex <= 48) {
      next = { ...next, observedLoadWatts: next.expectedLoadWatts + 1700 };
    }
    if (s.stepIndex >= 60 && s.stepIndex <= 66) {
      next = { ...next, observedSoc: 0.36 };
    }
    return next;
  });
  const gt2: InjectedFaultGroundTruth[] = [
    { faultType: 'load_spike', startStepIndex: 40, endStepIndex: 48, timestepMinutes: 15 },
    { faultType: 'soc_inconsistency', startStepIndex: 60, endStepIndex: 66, timestepMinutes: 15 },
  ];

  const ep3 = nominal().map((s) =>
    s.stepIndex >= 44 && s.stepIndex <= 52 ? { ...s, observedTrackerTiltDeg: 0 } : s,
  );
  const gt3: InjectedFaultGroundTruth[] = [
    { faultType: 'tracker_fault', startStepIndex: 44, endStepIndex: 52, timestepMinutes: 15 },
  ];

  return evaluateAnomalyDetectionBenchmark([
    { steps: ep1, groundTruth: gt1 },
    { steps: ep2, groundTruth: gt2 },
    { steps: ep3, groundTruth: gt3 },
  ]);
}

export function Phase07AnalyticsPanel({ scenarios }: Props) {
  // Default to tunis-dust-v1 so 07.5 soiling attribution is visible immediately.
  const defaultScenario = scenarios.find((s) => s.id === 'tunis-dust-v1') ?? scenarios[0]!;
  const [scenarioId, setScenarioId] = useState(defaultScenario.id);

  const scenario = useMemo(
    () => scenarios.find((s) => s.id === scenarioId) ?? defaultScenario,
    [scenarios, scenarioId, defaultScenario],
  );

  const diagnosis = useMemo(
    () => diagnoseScenarioFaults({ scenario, horizonHours: 24 }),
    [scenario],
  );

  const comparison = useMemo(
    () => runPairedPolicyComparison({ scenario, horizonHours: 24 }),
    [scenario],
  );

  const ac08Metrics = useMemo(() => runSampleAnomalyBenchmark(), []);

  return (
    <section className="mt-10 space-y-6">
      <div className="rounded-lg border border-rule bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-xs text-muted uppercase">
              07.5 · &quot;What Went Wrong&quot; Fault Attribution (D · Derived)
            </p>
            <h2 className="mt-1 font-display text-lg font-medium text-ink">
              Clear-sky expectation vs. realized yield ({scenario.id})
            </h2>
          </div>

          <select
            aria-label="Diagnostic scenario"
            value={scenarioId}
            onChange={(e) => setScenarioId(e.target.value)}
            className="bg-paper rounded border border-rule px-3 py-1.5 text-xs text-ink"
          >
            {scenarios.map((s) => (
              <option key={s.id} value={s.id}>
                {s.id} · {s.name}
              </option>
            ))}
          </select>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          <div className="bg-paper rounded border border-rule p-3">
            <div className="font-mono text-[11px] text-muted uppercase">Clear-Sky AC</div>
            <div className="mt-1 text-base font-medium text-ink">
              {diagnosis.expectedClearSkyAcKwh.toFixed(2)} kWh
            </div>
          </div>
          <div className="bg-paper rounded border border-rule p-3">
            <div className="font-mono text-[11px] text-muted uppercase">Actual Gross AC</div>
            <div className="mt-1 text-base font-medium text-ink">
              {diagnosis.actualGrossAcKwh.toFixed(2)} kWh
            </div>
          </div>
          <div className="bg-paper rounded border border-rule p-3">
            <div className="font-mono text-[11px] text-muted uppercase">Attributed Losses</div>
            <div className="mt-1 text-base font-medium text-ink">
              {diagnosis.totalAttributedLossKwh.toFixed(2)} kWh
            </div>
          </div>
          <div className="bg-paper rounded border border-rule p-3">
            <div className="font-mono text-[11px] text-muted uppercase">Top Cause</div>
            <div className="mt-1 text-sm font-medium text-ink">
              {diagnosis.topRootCause?.label ?? 'None'}
            </div>
          </div>
        </div>

        <div className="mt-4 space-y-2.5">
          {diagnosis.diagnostics.map((d) => (
            <div key={d.faultType} className="bg-paper rounded border border-rule p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-medium text-ink">
                  {d.label}{' '}
                  <span className="ml-2 rounded border border-rule px-1.5 py-0.5 font-mono text-[11px] uppercase">
                    {d.severity}
                  </span>
                </div>
                <div className="font-mono text-xs text-ink">
                  -{d.kwhLost.toFixed(3)} kWh ({d.shareOfTotalLossPct.toFixed(1)}% ·{' '}
                  {d.evidenceWindow.activeSteps} steps)
                </div>
              </div>
              <p className="mt-1.5 text-xs text-ink">{d.rootCauseSummary}</p>
              <p className="mt-1 font-mono text-[11px] text-muted">
                Caveat: {d.falsePositiveCaveat}
              </p>
            </div>
          ))}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-rule bg-surface p-5">
          <p className="font-mono text-xs text-muted uppercase">
            AC-08 Provisional · Fault-Injection Benchmark (Observable Only)
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-rule text-muted">
                  <th className="py-1.5">Fault Type</th>
                  <th className="py-1.5">Precision</th>
                  <th className="py-1.5">Recall</th>
                  <th className="py-1.5">Median Latency</th>
                  <th className="py-1.5">Gate</th>
                </tr>
              </thead>
              <tbody>
                {ac08Metrics.map((m) => (
                  <tr key={m.faultType} className="border-b border-rule/50">
                    <td className="py-1.5">{m.faultType}</td>
                    <td className="py-1.5">{m.precision.toFixed(2)}</td>
                    <td className="py-1.5">{m.recall.toFixed(2)}</td>
                    <td className="py-1.5">{m.medianLatencyHours.toFixed(2)} h</td>
                    <td className="py-1.5">{m.meetsAc08ProvisionalGate ? 'PASS' : 'FAIL'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-lg border border-rule bg-surface p-5">
          <p className="font-mono text-xs text-muted uppercase">
            AC-09–11 · Paired Policy Comparison (24 h · FNV-1a {comparison.inputManifestHash})
          </p>
          <p className="mt-1 font-mono text-[11px] text-muted">
            Oracle solver: {comparison.oracleSolver.algorithm} ({comparison.oracleSolver.status})
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-rule text-muted">
                  <th className="py-1.5">Policy</th>
                  <th className="py-1.5">Self-Cons.</th>
                  <th className="py-1.5">Unmet kWh</th>
                  <th className="py-1.5">Curtail kWh</th>
                  <th className="py-1.5">Import Cost</th>
                </tr>
              </thead>
              <tbody>
                {[
                  { label: 'Baseline', m: comparison.baseline },
                  { label: 'Scheduler', m: comparison.scheduler },
                  { label: 'Oracle', m: comparison.oracle },
                ].map((row) => (
                  <tr key={row.label} className="border-b border-rule/50">
                    <td className="py-1.5">{row.label}</td>
                    <td className="py-1.5">{row.m.selfConsumptionPct.toFixed(1)}%</td>
                    <td className="py-1.5">{row.m.unmetDemandKwh.toFixed(3)}</td>
                    <td className="py-1.5">{row.m.curtailmentKwh.toFixed(3)}</td>
                    <td className="py-1.5">
                      {row.m.importCostTnd === null
                        ? 'n/a (unverified)'
                        : `${row.m.importCostTnd.toFixed(2)} TND`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
