'use client';

/**
 * Phase 07.3–07.4 pinned browser ONNX inference runtime (`onnxruntime-web`) with
 * SHA-256 artifact verification (`FR-FCT-06`), versioned causal preprocessing,
 * health monitoring, and automatic fallback to named causal baselines.
 */
import * as ort from 'onnxruntime-web';
import {
  LOAD_FEATURE_BOUNDS,
  LOAD_FEATURE_NAMES,
  PV_FEATURE_BOUNDS,
  PV_FEATURE_NAMES,
  buildLoadFeatureVector,
  buildPvFeatureVector,
  createModelHealthMonitor,
  forecastPersistenceBaseline,
  forecastTimeOfDayBaseline,
  verifyModelDescriptorIntegrity,
  watts,
  type ForecastModelDescriptor,
  type HistoricalObservation,
  type Instant,
  type LoadForecastSeries,
  type ModelHealthMonitor,
  type ModelHealthSnapshot,
  type PvForecastSeries,
  type Scenario,
  type WeatherFrame,
} from '@dar-chams/engine';

export interface OnnxRegistryDocument {
  readonly schemaVersion: string;
  readonly datasetId: string;
  readonly datasetSha256: string;
  readonly syntheticDataProportion: number;
  readonly models: readonly ForecastModelDescriptor[];
}

export interface BrowserModelSession {
  readonly descriptor: ForecastModelDescriptor;
  readonly session: ort.InferenceSession;
  readonly observedSha256: string;
  readonly health: ModelHealthMonitor;
}

let configuredWasmEnv = false;

export function configureOnnxRuntimeEnvironment(wasmBasePath = '/onnxruntime/'): void {
  if (configuredWasmEnv) return;
  if (typeof window !== 'undefined' && ort.env?.wasm) {
    ort.env.wasm.wasmPaths = wasmBasePath;
    ort.env.wasm.numThreads = 1;
  }
  configuredWasmEnv = true;
}

export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const buffer = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = new Uint8Array(buffer.byteLength);
  copy.set(buffer);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Loads and SHA-256 verifies a single pinned ONNX artifact via `onnxruntime-web`. */
export async function loadVerifiedOnnxSession(input: {
  readonly descriptor: ForecastModelDescriptor;
  readonly modelBytes: Uint8Array;
  readonly wasmBasePath?: string;
}): Promise<BrowserModelSession> {
  configureOnnxRuntimeEnvironment(input.wasmBasePath);
  const observedSha256 = await sha256Hex(input.modelBytes);
  const check = verifyModelDescriptorIntegrity(input.descriptor, observedSha256);
  if (!check.ok) {
    throw new Error(check.reason ?? 'ONNX artifact verification failed');
  }
  const executionProviders = typeof window === 'undefined' ? undefined : ['wasm'];
  const session = await ort.InferenceSession.create(
    input.modelBytes,
    executionProviders ? { executionProviders } : undefined,
  );
  const isPv = input.descriptor.target === 'pv_ac_watts';
  const health = createModelHealthMonitor({
    descriptor: input.descriptor,
    observedArtifactSha256: observedSha256,
    featureNames: isPv ? PV_FEATURE_NAMES : LOAD_FEATURE_NAMES,
    featureBounds: isPv ? PV_FEATURE_BOUNDS : LOAD_FEATURE_BOUNDS,
  });
  return {
    descriptor: input.descriptor,
    session,
    observedSha256,
    health,
  };
}

/** Fetches registry + verified ONNX bytes in the browser from local `/models/`. */
export async function fetchVerifiedModelRegistry(
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{
  readonly registry: OnnxRegistryDocument;
  readonly pvSession: BrowserModelSession;
  readonly loadSession: BrowserModelSession;
}> {
  const regRes = await fetchImpl('/models/registry.json');
  if (!regRes.ok) {
    throw new Error(`Failed to load /models/registry.json (HTTP ${regRes.status})`);
  }
  const registry = (await regRes.json()) as OnnxRegistryDocument;
  const pvDesc = registry.models.find((m) => m.target === 'pv_ac_watts');
  const loadDesc = registry.models.find((m) => m.target === 'load_watts');
  if (!pvDesc || !loadDesc) {
    throw new Error('Model registry is missing required PV or Load model descriptor.');
  }
  const [pvRes, loadRes] = await Promise.all([
    fetchImpl(pvDesc.publicPath),
    fetchImpl(loadDesc.publicPath),
  ]);
  if (!pvRes.ok || !loadRes.ok) {
    throw new Error('Failed to load pinned ONNX artifact from /models/.');
  }
  const [pvBuf, loadBuf] = await Promise.all([pvRes.arrayBuffer(), loadRes.arrayBuffer()]);
  const [pvSession, loadSession] = await Promise.all([
    loadVerifiedOnnxSession({ descriptor: pvDesc, modelBytes: new Uint8Array(pvBuf) }),
    loadVerifiedOnnxSession({ descriptor: loadDesc, modelBytes: new Uint8Array(loadBuf) }),
  ]);
  return { registry, pvSession, loadSession };
}

export interface RunPvInferenceInput {
  readonly session: BrowserModelSession | null;
  readonly descriptor: ForecastModelDescriptor;
  readonly scenario: Scenario;
  readonly originInstant: Instant;
  readonly pvLag0W: number;
  readonly pvLag1hW: number;
  readonly forecastFrames: readonly WeatherFrame[];
  readonly history?: readonly HistoricalObservation[];
}

export async function runPvForecastInference(input: RunPvInferenceInput): Promise<{
  readonly forecast: PvForecastSeries;
  readonly health: ModelHealthSnapshot | null;
}> {
  const horizons = input.forecastFrames.slice(0, 24);
  const featureRows = horizons.map((frame, idx) =>
    buildPvFeatureVector({
      horizonHours: idx + 1,
      targetInstant: frame.instant,
      site: input.scenario.site,
      forecastGhiWm2: frame.globalHorizontalIrradianceWm2,
      forecastDniWm2: frame.directNormalIrradianceWm2,
      forecastDhiWm2: frame.diffuseHorizontalIrradianceWm2,
      forecastTempC: frame.ambientTemperature,
      installedDcKwp: input.scenario.pv.installed_dc_kwp,
      pvLag0W: input.pvLag0W,
      pvLag1hW: input.pvLag1hW,
    }),
  );

  try {
    if (!input.session) {
      throw new Error('ONNX PV session unavailable');
    }
    const cols = PV_FEATURE_NAMES.length;
    const flat = new Float32Array(featureRows.length * cols);
    featureRows.forEach((row, r) => row.forEach((v, c) => (flat[r * cols + c] = v)));
    const tensor = new ort.Tensor('float32', flat, [featureRows.length, cols]);
    const out = await input.session.session.run({
      [input.session.descriptor.inputName]: tensor,
    });
    const outTensor = out[input.session.descriptor.outputName];
    if (!outTensor) {
      throw new Error(`Missing output tensor "${input.session.descriptor.outputName}"`);
    }
    const raw = outTensor.data as Float32Array;
    input.session.health.recordInference({ featureRows, fallbackUsed: false });
    return {
      forecast: {
        target: 'pv_ac_watts',
        unit: 'W',
        issueInstant: input.originInstant,
        issueIntervalMinutes: 60,
        modelId: input.descriptor.modelId,
        modelVersion: input.descriptor.modelVersion,
        preprocessingVersion: input.descriptor.preprocessingVersion,
        onnxArtifactSha256: input.session.observedSha256,
        syntheticDataProportion: input.descriptor.syntheticDataProportion,
        provenance: 'F',
        fallbackUsed: false,
        fallbackReason: null,
        points: horizons.map((frame, idx) => ({
          horizonHours: idx + 1,
          targetInstant: frame.instant,
          predictedWatts: watts(Math.max(0, Number(raw[idx] ?? 0))),
          provenance: 'F',
        })),
      },
      health: input.session.health.snapshot(),
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    input.session?.health.recordInference({
      featureRows,
      fallbackUsed: true,
      fallbackReason: reason,
    });
    const fallbackPoints =
      input.history && input.history.length > 0
        ? forecastTimeOfDayBaseline({
            originInstant: input.originInstant,
            history: input.history,
            timezone: input.scenario.site.timezone,
            targetInstants: horizons.map((f, idx) => ({
              horizonHours: idx + 1,
              instant: f.instant,
            })),
          }).points
        : forecastPersistenceBaseline({
            originInstant: input.originInstant,
            originObservedWatts: watts(input.pvLag0W),
            targetInstants: horizons.map((f, idx) => ({
              horizonHours: idx + 1,
              instant: f.instant,
            })),
          }).points;

    return {
      forecast: {
        target: 'pv_ac_watts',
        unit: 'W',
        issueInstant: input.originInstant,
        issueIntervalMinutes: 60,
        modelId: 'baseline-fallback',
        modelVersion: '1.0.0',
        preprocessingVersion: input.descriptor.preprocessingVersion,
        onnxArtifactSha256: null,
        syntheticDataProportion: 0,
        provenance: 'F',
        fallbackUsed: true,
        fallbackReason: reason,
        points: fallbackPoints,
      },
      health: input.session ? input.session.health.snapshot() : null,
    };
  }
}

export interface RunLoadInferenceInput {
  readonly session: BrowserModelSession | null;
  readonly descriptor: ForecastModelDescriptor;
  readonly scenario: Scenario;
  readonly originInstant: Instant;
  readonly loadLag0W: number;
  readonly loadLag1hW: number;
  readonly loadLag24hW: number;
  readonly loadSameHourHistMeanW: number;
  readonly dailyMeanLoadW: number;
  readonly forecastFrames: readonly WeatherFrame[];
  readonly history?: readonly HistoricalObservation[];
}

export async function runLoadForecastInference(input: RunLoadInferenceInput): Promise<{
  readonly forecast: LoadForecastSeries;
  readonly health: ModelHealthSnapshot | null;
}> {
  const horizons = input.forecastFrames.slice(0, 24);
  const featureRows = horizons.map((frame, idx) =>
    buildLoadFeatureVector({
      horizonHours: idx + 1,
      targetInstant: frame.instant,
      timezone: input.scenario.site.timezone,
      forecastTempC: frame.ambientTemperature,
      loadLag0W: input.loadLag0W,
      loadLag1hW: input.loadLag1hW,
      loadLag24hW: input.loadLag24hW,
      loadSameHourHistMeanW: input.loadSameHourHistMeanW,
      dailyMeanLoadW: input.dailyMeanLoadW,
    }),
  );

  try {
    if (!input.session) {
      throw new Error('ONNX Load session unavailable');
    }
    const cols = LOAD_FEATURE_NAMES.length;
    const flat = new Float32Array(featureRows.length * cols);
    featureRows.forEach((row, r) => row.forEach((v, c) => (flat[r * cols + c] = v)));
    const tensor = new ort.Tensor('float32', flat, [featureRows.length, cols]);
    const out = await input.session.session.run({
      [input.session.descriptor.inputName]: tensor,
    });
    const outTensor = out[input.session.descriptor.outputName];
    if (!outTensor) {
      throw new Error(`Missing output tensor "${input.session.descriptor.outputName}"`);
    }
    const raw = outTensor.data as Float32Array;
    input.session.health.recordInference({ featureRows, fallbackUsed: false });
    return {
      forecast: {
        target: 'load_watts',
        unit: 'W',
        issueInstant: input.originInstant,
        issueIntervalMinutes: 60,
        modelId: input.descriptor.modelId,
        modelVersion: input.descriptor.modelVersion,
        preprocessingVersion: input.descriptor.preprocessingVersion,
        onnxArtifactSha256: input.session.observedSha256,
        syntheticDataProportion: input.descriptor.syntheticDataProportion,
        provenance: 'F',
        fallbackUsed: false,
        fallbackReason: null,
        points: horizons.map((frame, idx) => ({
          horizonHours: idx + 1,
          targetInstant: frame.instant,
          predictedWatts: watts(Math.max(0, Number(raw[idx] ?? 0))),
          provenance: 'F',
        })),
      },
      health: input.session.health.snapshot(),
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    input.session?.health.recordInference({
      featureRows,
      fallbackUsed: true,
      fallbackReason: reason,
    });
    const fallbackPoints =
      input.history && input.history.length > 0
        ? forecastTimeOfDayBaseline({
            originInstant: input.originInstant,
            history: input.history,
            timezone: input.scenario.site.timezone,
            targetInstants: horizons.map((f, idx) => ({
              horizonHours: idx + 1,
              instant: f.instant,
            })),
          }).points
        : forecastPersistenceBaseline({
            originInstant: input.originInstant,
            originObservedWatts: watts(input.loadLag0W),
            targetInstants: horizons.map((f, idx) => ({
              horizonHours: idx + 1,
              instant: f.instant,
            })),
          }).points;

    return {
      forecast: {
        target: 'load_watts',
        unit: 'W',
        issueInstant: input.originInstant,
        issueIntervalMinutes: 60,
        modelId: 'baseline-fallback',
        modelVersion: '1.0.0',
        preprocessingVersion: input.descriptor.preprocessingVersion,
        onnxArtifactSha256: null,
        syntheticDataProportion: 0,
        provenance: 'F',
        fallbackUsed: true,
        fallbackReason: reason,
        points: fallbackPoints,
      },
      health: input.session ? input.session.health.snapshot() : null,
    };
  }
}
