/**
 * Phase 07.1–07.3 forecasting contracts: distinct PV/load forecast targets (`F`),
 * dataset manifests, and pinned ONNX model artifact descriptors (`FR-FCT-01`..`07`).
 */
import type { Instant } from '../time/instant.ts';
import type { Watts } from '../units/energy.ts';

export type ForecastTarget = 'pv_ac_watts' | 'load_watts';
export type ForecastBaselineName = 'persistence' | 'time_of_day' | 'weather_driven';

export interface ForecastPoint {
  readonly horizonHours: number;
  readonly targetInstant: Instant;
  readonly predictedWatts: Watts;
  readonly provenance: 'F';
}

export interface PvForecastSeries {
  readonly target: 'pv_ac_watts';
  readonly unit: 'W';
  readonly issueInstant: Instant;
  readonly issueIntervalMinutes: number;
  readonly modelId: string;
  readonly modelVersion: string;
  readonly preprocessingVersion: string;
  readonly onnxArtifactSha256: string | null;
  readonly syntheticDataProportion: number;
  readonly provenance: 'F';
  readonly fallbackUsed: boolean;
  readonly fallbackReason: string | null;
  readonly points: readonly ForecastPoint[];
}

export interface LoadForecastSeries {
  readonly target: 'load_watts';
  readonly unit: 'W';
  readonly issueInstant: Instant;
  readonly issueIntervalMinutes: number;
  readonly modelId: string;
  readonly modelVersion: string;
  readonly preprocessingVersion: string;
  readonly onnxArtifactSha256: string | null;
  readonly syntheticDataProportion: number;
  readonly provenance: 'F';
  readonly fallbackUsed: boolean;
  readonly fallbackReason: string | null;
  readonly points: readonly ForecastPoint[];
}

export interface ForecastHorizonMetric {
  readonly horizonHours: number;
  readonly sampleCount: number;
  readonly observedMeanWatts: number;
  readonly maeWatts: number;
  readonly rmseWatts: number;
  readonly mapePct: number | null;
  readonly baselineName: ForecastBaselineName;
  readonly baselineMaeWatts: number;
  readonly baselineRmseWatts: number;
  readonly skillScoreVsBaseline: number;
  readonly regressionPct: number;
}

export interface RetentionGateEvaluation {
  readonly retained: boolean;
  readonly medianSkillScore: number;
  readonly worstHorizonRegressionPct: number;
  readonly horizonCount: number;
  readonly reason: string;
}

export interface ForecastModelDescriptor {
  readonly modelId: string;
  readonly target: ForecastTarget;
  readonly algorithm: string;
  readonly modelVersion: string;
  readonly preprocessingVersion: string;
  readonly onnxFile: string;
  readonly publicPath: string;
  readonly onnxSha256: string;
  readonly inputName: string;
  readonly outputName: string;
  readonly featureNames: readonly string[];
  readonly trainedAt: string;
  readonly seed: number;
  readonly syntheticDataProportion: number;
  readonly baselineComparedAgainst: ForecastBaselineName;
  readonly retained: boolean;
  readonly retentionGate: RetentionGateEvaluation;
  readonly metricsByHorizon: readonly ForecastHorizonMetric[];
}

export interface DatasetManifest {
  readonly schemaVersion: string;
  readonly datasetId: string;
  readonly generatorVersion: string;
  readonly created: string;
  readonly provenance: 'S';
  readonly synthetic: true;
  readonly measurementClaim: false;
  readonly syntheticDataProportion: number;
  readonly scenarios: readonly string[];
  readonly seed: number;
  readonly featureSchemaVersion: string;
  readonly pvFeatureNames: readonly string[];
  readonly loadFeatureNames: readonly string[];
  readonly splitBoundaries: {
    readonly trainRows: number;
    readonly validationRows: number;
    readonly testRows: number;
    readonly trainEndInstant: string;
    readonly validationEndInstant: string;
    readonly testStartInstant: string;
    readonly testEndInstant: string;
  };
  readonly totalRows: number;
  readonly datasetSha256: string;
}

export interface ModelArtifactVerification {
  readonly ok: boolean;
  readonly reason: string | null;
}

/**
 * Verifies exact artifact identity (`FR-FCT-06`) before browser or test execution accepts
 * an ONNX session's outputs, preventing silent substitution of unverified artifacts.
 */
export function verifyModelDescriptorIntegrity(
  descriptor: ForecastModelDescriptor,
  actualOnnxSha256: string,
): ModelArtifactVerification {
  if (!descriptor.retained || !descriptor.retentionGate.retained) {
    return {
      ok: false,
      reason: `Model "${descriptor.modelId}" is not retained by the AC-07 baseline skill gate.`,
    };
  }
  const normalizedExpected = descriptor.onnxSha256.trim().toLowerCase();
  const normalizedActual = actualOnnxSha256.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedActual) || normalizedExpected !== normalizedActual) {
    return {
      ok: false,
      reason: `ONNX artifact SHA-256 mismatch for "${descriptor.modelId}": expected ${normalizedExpected}, got ${normalizedActual || '<empty>'}.`,
    };
  }
  return { ok: true, reason: null };
}
