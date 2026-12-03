/**
 * Phase 07.5 observable anomaly detector and AC-08 fault-injection evaluator
 * (`FR-ANM-01`, `FR-ANM-02`, `FR-ANM-03`, `FR-PV-10`, `FR-SIM-08`).
 * Consumes strictly observable telemetry/model expectations — never hidden fault flags.
 */
import type { Instant } from '../time/instant.ts';
import type { DiagnosticSeverity } from './fault-attribution.ts';

export type AnomalyKind =
  'pv_underproduction' | 'load_spike' | 'soc_inconsistency' | 'tracker_fault';

export interface ObservableDiagnosticStep {
  readonly stepIndex: number;
  readonly start: Instant;
  readonly end: Instant;
  readonly expectedPvAcWatts: number;
  readonly observedPvAcWatts: number;
  readonly expectedLoadWatts: number;
  readonly observedLoadWatts: number;
  readonly expectedSoc: number;
  readonly observedSoc: number;
  readonly expectedTrackerTiltDeg?: number;
  readonly observedTrackerTiltDeg?: number;
  readonly trackerWindStowed?: boolean;
}

export interface SystemAnomalyRecord {
  readonly faultType: AnomalyKind;
  readonly severity: DiagnosticSeverity;
  readonly anomalyScore: number;
  readonly evidenceWindow: {
    readonly start: Instant;
    readonly end: Instant;
    readonly startStepIndex: number;
    readonly endStepIndex: number;
    readonly stepCount: number;
  };
  readonly expectedRange: {
    readonly unit: 'W' | 'soc' | 'deg';
    readonly min: number;
    readonly max: number;
  };
  readonly observedValue: number;
  readonly falsePositiveCaveat: string;
  readonly summary: string;
}

export interface InjectedFaultGroundTruth {
  readonly faultType: AnomalyKind;
  readonly startStepIndex: number;
  readonly endStepIndex: number;
  readonly timestepMinutes: number;
}

export interface FaultTypeAccuracyMetrics {
  readonly faultType: AnomalyKind;
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precision: number;
  readonly recall: number;
  readonly medianLatencyHours: number;
  readonly meetsAc08ProvisionalGate: boolean;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/**
 * Runs consecutive-step threshold persistence over strictly observable steps (`FR-SIM-08`),
 * suppressing single-step measurement jitter and reporting severity, evidence window,
 * expected range, and false-positive caveat (`FR-ANM-03`).
 */
export function detectSystemAnomalies(
  steps: readonly ObservableDiagnosticStep[],
): readonly SystemAnomalyRecord[] {
  const records: SystemAnomalyRecord[] = [];
  const rules: Array<{
    readonly faultType: AnomalyKind;
    readonly minConsecutive: number;
    readonly unit: 'W' | 'soc' | 'deg';
    readonly caveat: string;
    readonly test: (step: ObservableDiagnosticStep) => {
      triggered: boolean;
      score: number;
      expectedMin: number;
      expectedMax: number;
      observed: number;
    };
    readonly summarize: (stepCount: number, observed: number, min: number, max: number) => string;
  }> = [
    {
      faultType: 'pv_underproduction',
      minConsecutive: 2,
      unit: 'W',
      caveat: 'Transient unmodeled cloud edge or bird shading can briefly mimic hardware loss.',
      test(s) {
        const exp = s.expectedPvAcWatts;
        const obs = s.observedPvAcWatts;
        if (exp < 350) {
          return {
            triggered: false,
            score: 0,
            expectedMin: 0,
            expectedMax: exp * 1.15,
            observed: obs,
          };
        }
        const ratio = obs / exp;
        const deficit = exp - obs;
        const triggered = deficit >= 160 && ratio < 0.86;
        return {
          triggered,
          score: triggered ? Math.min(1, 1 - ratio) : 0,
          expectedMin: Math.round(exp * 0.86),
          expectedMax: Math.round(exp * 1.1),
          observed: Math.round(obs),
        };
      },
      summarize: (n, obs, min, max) =>
        `PV AC averaged ${obs} W against expected ${min}–${max} W across ${n} consecutive intervals.`,
    },
    {
      faultType: 'load_spike',
      minConsecutive: 2,
      unit: 'W',
      caveat:
        'Unscheduled legitimate multi-appliance startup or space heating raises demand cleanly.',
      test(s) {
        const exp = Math.max(100, s.expectedLoadWatts);
        const upper = Math.max(exp + 650, exp * 1.65);
        const obs = s.observedLoadWatts;
        const triggered = obs > upper;
        return {
          triggered,
          score: triggered ? Math.min(1, (obs - upper) / Math.max(500, upper)) : 0,
          expectedMin: 0,
          expectedMax: Math.round(upper),
          observed: Math.round(obs),
        };
      },
      summarize: (n, obs, _min, max) =>
        `Household load spiked to ${obs} W above expected ceiling ${max} W for ${n} consecutive intervals.`,
    },
    {
      faultType: 'soc_inconsistency',
      minConsecutive: 2,
      unit: 'soc',
      caveat:
        'BMS cell-balancing recalibration at top/bottom voltage knees causes small SOC jumps.',
      test(s) {
        const diff = Math.abs(s.observedSoc - s.expectedSoc);
        const triggered = diff > 0.04;
        return {
          triggered,
          score: triggered ? Math.min(1, diff / 0.25) : 0,
          expectedMin: Math.max(0, Math.round((s.expectedSoc - 0.04) * 1000) / 1000),
          expectedMax: Math.min(1, Math.round((s.expectedSoc + 0.04) * 1000) / 1000),
          observed: Math.round(s.observedSoc * 1000) / 1000,
        };
      },
      summarize: (n, obs, min, max) =>
        `Observed battery SOC (${(obs * 100).toFixed(1)}%) diverged outside expected ${(min * 100).toFixed(1)}–${(max * 100).toFixed(1)}% over ${n} steps.`,
    },
    {
      faultType: 'tracker_fault',
      minConsecutive: 2,
      unit: 'deg',
      caveat: 'High-wind safety stow overrides tracking angle legitimately; check wind flag first.',
      test(s) {
        if (
          s.expectedTrackerTiltDeg === undefined ||
          s.observedTrackerTiltDeg === undefined ||
          s.trackerWindStowed
        ) {
          return { triggered: false, score: 0, expectedMin: 0, expectedMax: 90, observed: 0 };
        }
        const err = Math.abs(s.observedTrackerTiltDeg - s.expectedTrackerTiltDeg);
        const triggered = err > 8;
        return {
          triggered,
          score: triggered ? Math.min(1, err / 45) : 0,
          expectedMin: Math.max(0, Math.round((s.expectedTrackerTiltDeg - 8) * 10) / 10),
          expectedMax: Math.min(90, Math.round((s.expectedTrackerTiltDeg + 8) * 10) / 10),
          observed: Math.round(s.observedTrackerTiltDeg * 10) / 10,
        };
      },
      summarize: (n, obs, min, max) =>
        `Tracker angle (${obs}°) held outside target ${min}–${max}° across ${n} calm intervals.`,
    },
  ];

  for (const rule of rules) {
    let runStartIdx = -1;
    let maxScore = 0;
    let lastEval = { expectedMin: 0, expectedMax: 0, observed: 0 };
    for (let i = 0; i <= steps.length; i += 1) {
      const s = steps[i];
      const res = s ? rule.test(s) : null;
      if (res && res.triggered) {
        if (runStartIdx === -1) runStartIdx = i;
        maxScore = Math.max(maxScore, res.score);
        lastEval = {
          expectedMin: res.expectedMin,
          expectedMax: res.expectedMax,
          observed: res.observed,
        };
      } else if (runStartIdx !== -1) {
        const runEndIdx = i - 1;
        const count = runEndIdx - runStartIdx + 1;
        if (count >= rule.minConsecutive) {
          const first = steps[runStartIdx]!;
          const last = steps[runEndIdx]!;
          const severity: DiagnosticSeverity =
            maxScore >= 0.65 || count >= 8
              ? 'high'
              : maxScore >= 0.3 || count >= 4
                ? 'medium'
                : 'low';
          records.push({
            faultType: rule.faultType,
            severity,
            anomalyScore: Math.round(maxScore * 1000) / 1000,
            evidenceWindow: {
              start: first.start,
              end: last.end,
              startStepIndex: first.stepIndex,
              endStepIndex: last.stepIndex,
              stepCount: count,
            },
            expectedRange: {
              unit: rule.unit,
              min: lastEval.expectedMin,
              max: lastEval.expectedMax,
            },
            observedValue: lastEval.observed,
            falsePositiveCaveat: rule.caveat,
            summary: rule.summarize(
              count,
              lastEval.observed,
              lastEval.expectedMin,
              lastEval.expectedMax,
            ),
          });
        }
        runStartIdx = -1;
        maxScore = 0;
      }
    }
  }

  return records.sort((a, b) => a.evidenceWindow.startStepIndex - b.evidenceWindow.startStepIndex);
}

/**
 * Scores detector precision, recall, and median detection latency per fault type against
 * injected fault episodes (`FR-ANM-02`, provisional `AC-08`: precision >= 0.7, recall >= 0.8,
 * median latency <= 2.0 h).
 */
export function evaluateAnomalyDetectionBenchmark(
  episodes: ReadonlyArray<{
    readonly steps: readonly ObservableDiagnosticStep[];
    readonly groundTruth: readonly InjectedFaultGroundTruth[];
  }>,
): readonly FaultTypeAccuracyMetrics[] {
  const allTypes: readonly AnomalyKind[] = [
    'pv_underproduction',
    'load_spike',
    'soc_inconsistency',
    'tracker_fault',
  ];

  const results: FaultTypeAccuracyMetrics[] = [];
  for (const faultType of allTypes) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    const latenciesHours: number[] = [];

    for (const ep of episodes) {
      const detected = detectSystemAnomalies(ep.steps).filter((d) => d.faultType === faultType);
      const truths = ep.groundTruth.filter((g) => g.faultType === faultType);

      const matchedDetections = new Set<number>();
      for (const gt of truths) {
        const hitIdx = detected.findIndex(
          (d) =>
            d.evidenceWindow.endStepIndex >= gt.startStepIndex &&
            d.evidenceWindow.startStepIndex <= gt.endStepIndex,
        );
        if (hitIdx >= 0) {
          tp += 1;
          matchedDetections.add(hitIdx);
          const firstHit = Math.max(
            gt.startStepIndex,
            detected[hitIdx]!.evidenceWindow.startStepIndex,
          );
          const delaySteps = Math.max(0, firstHit - gt.startStepIndex);
          latenciesHours.push((delaySteps * gt.timestepMinutes) / 60);
        } else {
          fn += 1;
        }
      }
      fp += detected.filter((_, idx) => !matchedDetections.has(idx)).length;
    }

    if (tp + fn === 0 && fp === 0) continue;
    const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
    const medianLatencyHours = median(latenciesHours);
    results.push({
      faultType,
      truePositives: tp,
      falsePositives: fp,
      falseNegatives: fn,
      precision: Math.round(precision * 10_000) / 10_000,
      recall: Math.round(recall * 10_000) / 10_000,
      medianLatencyHours: Math.round(medianLatencyHours * 10_000) / 10_000,
      meetsAc08ProvisionalGate: precision >= 0.7 && recall >= 0.8 && medianLatencyHours <= 2.0,
    });
  }
  return results;
}
