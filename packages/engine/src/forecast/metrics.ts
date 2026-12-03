/**
 * Forecast accuracy scoring by horizon (`1..24 h`) with conditional MAPE rule
 * (`FR-FCT-05`) and model-retention skill gate (`AC-07`).
 */
import type {
  ForecastBaselineName,
  ForecastHorizonMetric,
  RetentionGateEvaluation,
} from './types.ts';

export interface HorizonErrorSample {
  readonly horizonHours: number;
  readonly observedWatts: number;
  readonly modelPredictedWatts: number;
  readonly baselinePredictedWatts: number;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/**
 * Scores model vs. named baseline across horizons (`1..24 h`), applying the strict
 * `FR-FCT-05` rule: MAPE is reported only where window observed mean >= 10% of the
 * overall series non-zero mean, and `null` (`n/a`) otherwise.
 */
export function scoreForecastHorizons(input: {
  readonly samples: readonly HorizonErrorSample[];
  readonly baselineName: ForecastBaselineName;
}): readonly ForecastHorizonMetric[] {
  const nonZeroObs = input.samples.filter((s) => s.observedWatts > 0).map((s) => s.observedWatts);
  const seriesNonZeroMean =
    nonZeroObs.length > 0 ? nonZeroObs.reduce((sum, v) => sum + v, 0) / nonZeroObs.length : 0;

  const grouped = new Map<number, HorizonErrorSample[]>();
  for (const sample of input.samples) {
    const bucket = grouped.get(sample.horizonHours) ?? [];
    bucket.push(sample);
    grouped.set(sample.horizonHours, bucket);
  }

  const horizons = [...grouped.keys()].sort((a, b) => a - b);
  return horizons.map((horizonHours) => {
    const rows = grouped.get(horizonHours)!;
    const n = rows.length;
    let sumObs = 0;
    let sumAbsModel = 0;
    let sumSqModel = 0;
    let sumAbsBase = 0;
    let sumSqBase = 0;

    for (const r of rows) {
      const errM = r.modelPredictedWatts - r.observedWatts;
      const errB = r.baselinePredictedWatts - r.observedWatts;
      sumObs += r.observedWatts;
      sumAbsModel += Math.abs(errM);
      sumSqModel += errM * errM;
      sumAbsBase += Math.abs(errB);
      sumSqBase += errB * errB;
    }

    const observedMeanWatts = n > 0 ? sumObs / n : 0;
    const maeWatts = n > 0 ? sumAbsModel / n : 0;
    const rmseWatts = n > 0 ? Math.sqrt(sumSqModel / n) : 0;
    const baselineMaeWatts = n > 0 ? sumAbsBase / n : 0;
    const baselineRmseWatts = n > 0 ? Math.sqrt(sumSqBase / n) : 0;

    let mapePct: number | null = null;
    if (seriesNonZeroMean > 0 && observedMeanWatts >= 0.1 * seriesNonZeroMean) {
      const positiveRows = rows.filter((r) => r.observedWatts > 0);
      if (positiveRows.length > 0) {
        mapePct =
          (positiveRows.reduce(
            (acc, r) => acc + Math.abs(r.modelPredictedWatts - r.observedWatts) / r.observedWatts,
            0,
          ) /
            positiveRows.length) *
          100;
      }
    }

    const skillScoreVsBaseline =
      baselineMaeWatts > 1e-9 ? 1 - maeWatts / baselineMaeWatts : maeWatts <= 1e-9 ? 0 : -1;
    const regressionPct =
      baselineMaeWatts > 1e-9
        ? ((maeWatts - baselineMaeWatts) / baselineMaeWatts) * 100
        : maeWatts > 1e-9
          ? 100
          : 0;

    return {
      horizonHours,
      sampleCount: n,
      observedMeanWatts,
      maeWatts,
      rmseWatts,
      mapePct,
      baselineName: input.baselineName,
      baselineMaeWatts,
      baselineRmseWatts,
      skillScoreVsBaseline,
      regressionPct,
    };
  });
}

/**
 * Enforces `AC-07`: retains a learned model if and only if median horizon skill > 0
 * AND no individual horizon regresses by more than 5% vs. baseline.
 */
export function evaluateModelRetentionGate(
  metricsByHorizon: readonly ForecastHorizonMetric[],
): RetentionGateEvaluation {
  if (metricsByHorizon.length === 0) {
    return {
      retained: false,
      medianSkillScore: -1,
      worstHorizonRegressionPct: 100,
      horizonCount: 0,
      reason: 'No horizon evaluation samples provided.',
    };
  }
  const medianSkillScore = median(metricsByHorizon.map((m) => m.skillScoreVsBaseline));
  const worstHorizonRegressionPct = Math.max(...metricsByHorizon.map((m) => m.regressionPct));
  const medianOk = medianSkillScore > 0;
  const maxRegOk = worstHorizonRegressionPct <= 5.0;
  const retained = medianOk && maxRegOk;

  const reason = retained
    ? `Retained: median skill ${(medianSkillScore * 100).toFixed(2)}% > 0% and worst horizon regression ${worstHorizonRegressionPct.toFixed(2)}% <= 5.0%.`
    : `Rejected: median skill ${(medianSkillScore * 100).toFixed(2)}%, worst horizon regression ${worstHorizonRegressionPct.toFixed(2)}% (requires median > 0% and <= 5.0% max regression).`;

  return {
    retained,
    medianSkillScore,
    worstHorizonRegressionPct,
    horizonCount: metricsByHorizon.length,
    reason,
  };
}
