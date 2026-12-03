/**
 * Phase 07.4 model-health and drift monitoring hooks (`FR-FCT-04`, `FR-FCT-06`).
 * Tracks input bounds, missing values, rolling residuals, model version, stale flag,
 * and baseline fallback frequency without ever retraining on test data.
 */
import type { FeatureBound } from './features.ts';
import type { ForecastModelDescriptor } from './types.ts';
import { verifyModelDescriptorIntegrity } from './types.ts';

export type ModelHealthStatus = 'healthy' | 'degraded' | 'stale' | 'fallback';

export interface ModelHealthConfig {
  readonly descriptor: ForecastModelDescriptor;
  readonly observedArtifactSha256: string;
  readonly featureNames: readonly string[];
  readonly featureBounds: Readonly<Record<string, FeatureBound>>;
  readonly rollingWindowSize?: number;
  readonly staleAfterDays?: number;
  readonly driftMaeThresholdWatts?: number;
  readonly fallbackRatioDegradedThreshold?: number;
}

export interface ModelHealthSnapshot {
  readonly modelId: string;
  readonly target: ForecastModelDescriptor['target'];
  readonly modelVersion: string;
  readonly preprocessingVersion: string;
  readonly artifactSha256: string;
  readonly artifactVerified: boolean;
  readonly artifactError: string | null;
  readonly totalPredictions: number;
  readonly fallbackCount: number;
  readonly fallbackFrequency: number;
  readonly missingValueCount: number;
  readonly outOfBoundsFeatureCount: number;
  readonly outOfBoundsFeatures: readonly string[];
  readonly rollingSampleCount: number;
  readonly rollingMaeWatts: number | null;
  readonly rollingRmseWatts: number | null;
  readonly rollingBiasWatts: number | null;
  readonly driftDetected: boolean;
  readonly staleModel: boolean;
  readonly status: ModelHealthStatus;
  readonly lastFallbackReason: string | null;
  readonly retrainingPermittedOnTest: false;
}

export interface ModelHealthMonitor {
  recordInference(input: {
    readonly featureRows: readonly (readonly number[])[];
    readonly fallbackUsed: boolean;
    readonly fallbackReason?: string | null;
  }): void;
  recordResidual(input: { readonly predictedWatts: number; readonly actualWatts: number }): void;
  snapshot(nowMs?: number): ModelHealthSnapshot;
}

/** Creates an immutable-snapshot model health & drift monitor (read-only w.r.t. weights). */
export function createModelHealthMonitor(config: ModelHealthConfig): ModelHealthMonitor {
  const windowSize = Math.max(4, config.rollingWindowSize ?? 48);
  const staleAfterMs = (config.staleAfterDays ?? 30) * 86_400_000;
  const driftMaeThreshold = config.driftMaeThresholdWatts ?? 450;
  const fallbackRatioThreshold = config.fallbackRatioDegradedThreshold ?? 0.2;

  const integrity = verifyModelDescriptorIntegrity(
    config.descriptor,
    config.observedArtifactSha256,
  );
  const trainedAtMs = Date.parse(config.descriptor.trainedAt);

  let totalPredictions = 0;
  let fallbackCount = 0;
  let missingValueCount = 0;
  let outOfBoundsFeatureCount = 0;
  const outOfBoundsNames = new Set<string>();
  let lastFallbackReason: string | null = integrity.ok ? null : integrity.reason;
  const residuals: number[] = [];

  return {
    recordInference(input) {
      totalPredictions += 1;
      if (input.fallbackUsed || !integrity.ok) {
        fallbackCount += 1;
        if (input.fallbackReason) lastFallbackReason = input.fallbackReason;
      }
      for (const row of input.featureRows) {
        for (let i = 0; i < config.featureNames.length; i += 1) {
          const name = config.featureNames[i]!;
          const value = row[i];
          if (value === undefined || !Number.isFinite(value)) {
            missingValueCount += 1;
            continue;
          }
          const bound = config.featureBounds[name];
          if (bound && (value < bound.min || value > bound.max)) {
            outOfBoundsFeatureCount += 1;
            outOfBoundsNames.add(name);
          }
        }
      }
    },

    recordResidual(input) {
      if (!Number.isFinite(input.predictedWatts) || !Number.isFinite(input.actualWatts)) return;
      residuals.push(input.predictedWatts - input.actualWatts);
      if (residuals.length > windowSize) residuals.shift();
    },

    snapshot(nowMs = Date.now()): ModelHealthSnapshot {
      const fallbackFrequency = totalPredictions > 0 ? fallbackCount / totalPredictions : 0;
      const rollingSampleCount = residuals.length;
      const rollingMaeWatts =
        rollingSampleCount > 0
          ? residuals.reduce((s, r) => s + Math.abs(r), 0) / rollingSampleCount
          : null;
      const rollingRmseWatts =
        rollingSampleCount > 0
          ? Math.sqrt(residuals.reduce((s, r) => s + r * r, 0) / rollingSampleCount)
          : null;
      const rollingBiasWatts =
        rollingSampleCount > 0 ? residuals.reduce((s, r) => s + r, 0) / rollingSampleCount : null;

      const driftDetected = rollingMaeWatts !== null && rollingMaeWatts > driftMaeThreshold;
      const staleModel =
        !Number.isFinite(trainedAtMs) || Math.max(0, nowMs - trainedAtMs) > staleAfterMs;

      let status: ModelHealthStatus = 'healthy';
      if (!integrity.ok || (totalPredictions > 0 && fallbackCount === totalPredictions)) {
        status = 'fallback';
      } else if (staleModel) {
        status = 'stale';
      } else if (
        driftDetected ||
        missingValueCount > 0 ||
        outOfBoundsFeatureCount > 0 ||
        fallbackFrequency >= fallbackRatioThreshold
      ) {
        status = 'degraded';
      }

      return {
        modelId: config.descriptor.modelId,
        target: config.descriptor.target,
        modelVersion: config.descriptor.modelVersion,
        preprocessingVersion: config.descriptor.preprocessingVersion,
        artifactSha256: config.observedArtifactSha256,
        artifactVerified: integrity.ok,
        artifactError: integrity.reason,
        totalPredictions,
        fallbackCount,
        fallbackFrequency,
        missingValueCount,
        outOfBoundsFeatureCount,
        outOfBoundsFeatures: [...outOfBoundsNames],
        rollingSampleCount,
        rollingMaeWatts,
        rollingRmseWatts,
        rollingBiasWatts,
        driftDetected,
        staleModel,
        status,
        lastFallbackReason,
        retrainingPermittedOnTest: false,
      };
    },
  };
}
