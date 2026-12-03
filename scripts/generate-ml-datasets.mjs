#!/usr/bin/env node
/**
 * Phase 07.2–07.3 tagged synthetic training/validation/test dataset generator (`FR-FCT-03`, `FR-FCT-07`).
 * Strictly chronological (zero shuffling across time), strictly causal at every forecast origin,
 * and explicitly tagged synthetic (provenance `'S'`, `measurementClaim: false`).
 *
 * Outputs:
 * - datasets/phase07-synthetic-training.jsonl (gitignored regenerable rows)
 * - models/dataset-manifest.json (committed manifest with split boundaries, schema, & checksum)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  calculatePvSystemStep,
  celsius,
  createDailyStepGridForScenario,
  createSyntheticWeather,
  instantEpochMilliseconds,
  simulateHouseholdLoadTrace,
  stepAt,
  watts,
} from '../packages/engine/src/index.ts';
import {
  forecastLoadWeatherDrivenBaseline,
  forecastPersistenceBaseline,
  forecastPvWeatherDrivenBaseline,
  forecastTimeOfDayBaseline,
} from '../packages/engine/src/forecast/baselines.ts';
import {
  LOAD_FEATURE_NAMES,
  LOAD_PREPROCESSING_VERSION,
  PV_FEATURE_NAMES,
  PV_PREPROCESSING_VERSION,
  buildLoadFeatureVector,
  buildPvFeatureVector,
} from '../packages/engine/src/forecast/features.ts';

const ROOT = path.resolve('.');
const GENERATOR_VERSION = 'dar-chams-ml-dataset-v1.0.0';
const SEED = 20260701;
const DAYS_TOTAL = 45; // 27d train, 9d val, 9d test (chronological 60/20/20 split)
const TRAIN_DAYS = 27;
const VAL_DAYS = 9;
const SYSTEM_DERATE = 0.9;

function deterministicNoise(seed, index, salt) {
  let x = (seed ^ (index * 0x9e3779b1) ^ salt) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 0x1_0000_0000 - 0.5;
}

const typicalScenario = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'scenarios', 'tunis-typical-v1.json'), 'utf8'),
);

const startIso = '2026-01-01T00:00:00+01:00';
const horizonHoursTotal = DAYS_TOTAL * 24;
const grid = createDailyStepGridForScenario(startIso, 60, horizonHoursTotal);

const realizedWeather = createSyntheticWeather({
  site: typicalScenario.site,
  grid,
  weather: typicalScenario.weather,
  seed: SEED,
});

// Forecast weather mirrors typical NWP forecast drift relative to realized synthetic sky:
// mild positive cloud forecast bias + slight horizon error growth, preserving diurnal envelope.
const forecastWeather = realizedWeather.map((frame, idx) => {
  const driftBias = 0.94 + 0.08 * deterministicNoise(SEED, idx, 0x1111);
  return {
    ...frame,
    ambientTemperature: celsius(
      frame.ambientTemperature + deterministicNoise(SEED, idx, 0x2222) * 1.6,
    ),
    globalHorizontalIrradianceWm2: Math.max(0, frame.globalHorizontalIrradianceWm2 * driftBias),
    directNormalIrradianceWm2: Math.max(0, frame.directNormalIrradianceWm2 * driftBias),
    diffuseHorizontalIrradianceWm2: Math.max(
      0,
      frame.diffuseHorizontalIrradianceWm2 * (2 - driftBias),
    ),
    provenance: 'X',
  };
});

// Simulate realized PV across the chronological 45-day grid using engine physics.
const pvObservedWatts = [];
let prevOrientation;
for (let i = 0; i < grid.stepCount; i += 1) {
  const step = stepAt(grid, i);
  const res = calculatePvSystemStep({
    system: typicalScenario.pv,
    inverter: typicalScenario.inverter,
    step,
    site: typicalScenario.site,
    weather: realizedWeather[i],
    systemDerate: SYSTEM_DERATE,
    previousOrientation: prevOrientation,
  });
  prevOrientation = res.tracker;
  pvObservedWatts.push(res.inverter.acPower);
}

// Simulate realized household load using engine household simulation + synthetic weekend/HVAC signal.
const baseTrace = simulateHouseholdLoadTrace(
  typicalScenario.household,
  grid,
  typicalScenario.site.timezone,
  SEED,
);

const loadObservedWatts = baseTrace.steps.map((s, idx) => {
  const stepInstant = stepAt(grid, idx).start;
  const d = new Date(instantEpochMilliseconds(stepInstant));
  const dayName = new Intl.DateTimeFormat('en-US', {
    timeZone: typicalScenario.site.timezone,
    weekday: 'short',
  }).format(d);
  const hour = Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: typicalScenario.site.timezone,
      hour: '2-digit',
      hour12: false,
    }).format(d),
  );
  const isWeekend = dayName === 'Sat' || dayName === 'Sun';
  const temp = realizedWeather[idx].ambientTemperature;
  // Synthetic occupancy boost on weekends + thermal cooling load above 20 °C (never claimed as measured).
  const weekendBoost = isWeekend && hour >= 9 && hour <= 22 ? 260 : 0;
  const thermalHvac = Math.max(0, temp - 20) * (hour >= 11 && hour <= 21 ? 65 : 18);
  const jitter = deterministicNoise(SEED, idx, 0x3333) * 70;
  return Math.max(40, Math.round(s.totalLoadWatts + weekendBoost + thermalHvac + jitter));
});

const pvHistory = pvObservedWatts.map((w, idx) => ({
  instant: stepAt(grid, idx).start,
  watts: watts(w),
}));
const loadHistory = loadObservedWatts.map((w, idx) => ({
  instant: stepAt(grid, idx).start,
  watts: watts(w),
}));

// Warm up 48h so 24h lag & same-hour trailing mean exist causally before first origin.
const firstOriginIdx = 48;
const lastOriginIdx = grid.stepCount - 25;
const totalOrigins = lastOriginIdx - firstOriginIdx + 1;
const trainOriginsEnd = firstOriginIdx + Math.floor((TRAIN_DAYS / DAYS_TOTAL) * totalOrigins);
const valOriginsEnd = trainOriginsEnd + Math.floor((VAL_DAYS / DAYS_TOTAL) * totalOrigins);

function splitOf(originIdx) {
  if (originIdx < trainOriginsEnd) return 'train';
  if (originIdx < valOriginsEnd) return 'validation';
  return 'test';
}

fs.mkdirSync(path.join(ROOT, 'datasets'), { recursive: true });
fs.mkdirSync(path.join(ROOT, 'models'), { recursive: true });

const datasetPath = path.join(ROOT, 'datasets', 'phase07-synthetic-training.jsonl');
const outStream = fs.createWriteStream(datasetPath, { encoding: 'utf8' });

const splitCounts = { train: 0, validation: 0, test: 0 };
let trainEndInstant = '';
let validationEndInstant = '';
let testStartInstant = '';
let testEndInstant = '';

const hasher = crypto.createHash('sha256');

for (let o = firstOriginIdx; o <= lastOriginIdx; o += 1) {
  const originStep = stepAt(grid, o);
  const originInstant = originStep.start;
  const split = splitOf(o);
  const originIso = new Date(instantEpochMilliseconds(originInstant)).toISOString();

  if (split === 'train') trainEndInstant = originIso;
  if (split === 'validation') validationEndInstant = originIso;
  if (split === 'test') {
    if (!testStartInstant) testStartInstant = originIso;
    testEndInstant = originIso;
  }

  const targetSlots = Array.from({ length: 24 }, (_, k) => {
    const h = k + 1;
    const tIdx = o + h;
    return {
      horizonHours: h,
      instant: stepAt(grid, tIdx).start,
      forecastGhiWm2: forecastWeather[tIdx].globalHorizontalIrradianceWm2,
      forecastTempC: forecastWeather[tIdx].ambientTemperature,
      tIdx,
    };
  });

  const pvCausalHist = pvHistory.slice(0, o + 1);
  const loadCausalHist = loadHistory.slice(0, o + 1);

  const pvPersist = forecastPersistenceBaseline({
    originInstant,
    originObservedWatts: watts(pvObservedWatts[o]),
    targetInstants: targetSlots,
  }).points;
  const pvTod = forecastTimeOfDayBaseline({
    originInstant,
    history: pvCausalHist,
    timezone: typicalScenario.site.timezone,
    targetInstants: targetSlots,
  }).points;
  const pvWeatherBase = forecastPvWeatherDrivenBaseline({
    originInstant,
    site: typicalScenario.site,
    installedDcKwp: typicalScenario.pv.installed_dc_kwp,
    targets: targetSlots,
  }).points;

  const loadPersist = forecastPersistenceBaseline({
    originInstant,
    originObservedWatts: watts(loadObservedWatts[o]),
    targetInstants: targetSlots,
  }).points;
  const loadTod = forecastTimeOfDayBaseline({
    originInstant,
    history: loadCausalHist,
    timezone: typicalScenario.site.timezone,
    targetInstants: targetSlots,
  }).points;
  const loadWeatherBase = forecastLoadWeatherDrivenBaseline({
    originInstant,
    history: loadCausalHist,
    timezone: typicalScenario.site.timezone,
    targets: targetSlots,
  }).points;

  // Daily mean strictly over prior 24h <= origin.
  let dailySum = 0;
  for (let dIdx = o - 23; dIdx <= o; dIdx += 1) {
    dailySum += loadObservedWatts[dIdx];
  }
  const dailyMeanLoadW = dailySum / 24;

  for (let k = 0; k < 24; k += 1) {
    const h = k + 1;
    const tIdx = o + h;
    const targetFrame = forecastWeather[tIdx];
    const targetInstant = targetFrame.instant;

    const pvX = buildPvFeatureVector({
      horizonHours: h,
      targetInstant,
      site: typicalScenario.site,
      forecastGhiWm2: targetFrame.globalHorizontalIrradianceWm2,
      forecastDniWm2: targetFrame.directNormalIrradianceWm2,
      forecastDhiWm2: targetFrame.diffuseHorizontalIrradianceWm2,
      forecastTempC: targetFrame.ambientTemperature,
      installedDcKwp: typicalScenario.pv.installed_dc_kwp,
      pvLag0W: pvObservedWatts[o],
      pvLag1hW: pvObservedWatts[o - 1],
    });

    const loadX = buildLoadFeatureVector({
      horizonHours: h,
      targetInstant,
      timezone: typicalScenario.site.timezone,
      forecastTempC: targetFrame.ambientTemperature,
      loadLag0W: loadObservedWatts[o],
      loadLag1hW: loadObservedWatts[o - 1],
      loadLag24hW: loadObservedWatts[tIdx - 24],
      loadSameHourHistMeanW: loadTod[k].predictedWatts,
      dailyMeanLoadW,
    });

    const row = {
      split,
      provenance: 'S',
      synthetic: true,
      originInstant,
      targetInstant,
      horizonHours: h,
      pv: {
        features: pvX,
        targetWatts: pvObservedWatts[tIdx],
        baselines: {
          persistence: pvPersist[k].predictedWatts,
          time_of_day: pvTod[k].predictedWatts,
          weather_driven: pvWeatherBase[k].predictedWatts,
        },
      },
      load: {
        features: loadX,
        targetWatts: loadObservedWatts[tIdx],
        baselines: {
          persistence: loadPersist[k].predictedWatts,
          time_of_day: loadTod[k].predictedWatts,
          weather_driven: loadWeatherBase[k].predictedWatts,
        },
      },
    };
    const line = `${JSON.stringify(row)}\n`;
    hasher.update(line);
    outStream.write(line);
    splitCounts[split] += 1;
  }
}

await new Promise((resolve, reject) => {
  outStream.end(resolve);
  outStream.on('error', reject);
});

const datasetSha256 = hasher.digest('hex');
const manifest = {
  schemaVersion: '1.0.0',
  datasetId: 'phase07-synthetic-tunis-v1',
  generatorVersion: GENERATOR_VERSION,
  created: '2026-12-03',
  provenance: 'S',
  synthetic: true,
  measurementClaim: false,
  syntheticDataProportion: 1.0,
  scenarios: ['tunis-typical-v1'],
  seed: SEED,
  featureSchemaVersion: `${PV_PREPROCESSING_VERSION}+${LOAD_PREPROCESSING_VERSION}`,
  pvFeatureNames: [...PV_FEATURE_NAMES],
  loadFeatureNames: [...LOAD_FEATURE_NAMES],
  splitBoundaries: {
    trainRows: splitCounts.train,
    validationRows: splitCounts.validation,
    testRows: splitCounts.test,
    trainEndInstant,
    validationEndInstant,
    testStartInstant,
    testEndInstant,
  },
  totalRows: splitCounts.train + splitCounts.validation + splitCounts.test,
  datasetSha256,
};

fs.writeFileSync(
  path.join(ROOT, 'models', 'dataset-manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8',
);

console.log(
  `Generated ${manifest.totalRows} synthetic causal rows (train=${splitCounts.train}, val=${splitCounts.validation}, test=${splitCounts.test})`,
);
console.log(`SHA-256: ${datasetSha256}`);
