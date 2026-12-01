import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ENGINE_NAME,
  ENGINE_VERSION,
  calculatePvSystemStep,
  celsius,
  createStepGrid,
  estimateClearSkyIrradiance,
  parseInstant,
  solarPositionAt,
  stepAt,
} from '../packages/engine/src/index.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixedPath = resolve(root, 'scenarios/tunis-typical-v1.json');
const trackingPath = resolve(root, 'scenarios/tunis-tracking-v1.json');
const outputPath = resolve(root, 'runs/exp-002/summary.json');

const fixedBytes = await readFile(fixedPath);
const trackingBytes = await readFile(trackingPath);
const fixedScenario = JSON.parse(fixedBytes.toString('utf8'));
const trackingScenario = JSON.parse(trackingBytes.toString('utf8'));

const comparable = (scenario) => {
  const copy = structuredClone(scenario);
  delete copy.id;
  delete copy.name;
  delete copy.description;
  delete copy.created;
  delete copy.provenance;
  delete copy.pv.tracker;
  return copy;
};
if (JSON.stringify(comparable(fixedScenario)) !== JSON.stringify(comparable(trackingScenario))) {
  throw new Error('tunis-typical-v1 and tunis-tracking-v1 differ outside pv.tracker');
}

const CASES = [
  {
    id: 'clear-winter',
    label: 'Clear winter solstice (2026-12-21)',
    start: '2026-12-21T00:00:00+01:00',
    irradianceScale: 1,
    ambientC: 15,
    windMps: 2.5,
    soilingOverride: null,
    shadingOverride: null,
  },
  {
    id: 'clear-summer',
    label: 'Clear summer solstice (2026-06-21)',
    start: '2026-06-21T00:00:00+01:00',
    irradianceScale: 1,
    ambientC: 28,
    windMps: 2.5,
    soilingOverride: null,
    shadingOverride: null,
  },
  {
    id: 'cloudy-summer',
    label: 'Cloudy summer day (45% irradiance)',
    start: '2026-06-21T00:00:00+01:00',
    irradianceScale: 0.45,
    ambientC: 26,
    windMps: 3.5,
    soilingOverride: null,
    shadingOverride: null,
  },
  {
    id: 'hot-summer',
    label: 'Hot summer heatwave (42 °C ambient)',
    start: '2026-06-21T00:00:00+01:00',
    irradianceScale: 1,
    ambientC: 42,
    windMps: 2.0,
    soilingOverride: null,
    shadingOverride: null,
  },
  {
    id: 'dusty-shaded',
    label: 'Dusty + afternoon shaded (12% soiling, 40% 14:00-16:00 shade)',
    start: '2026-06-21T00:00:00+01:00',
    irradianceScale: 1,
    ambientC: 30,
    windMps: 2.5,
    soilingOverride: 0.12,
    shadingOverride: { windows: [{ start: '14:00', end: '16:00', shading_loss: 0.4 }] },
  },
];

function evaluateDay(scenario, spec) {
  const pv = {
    ...structuredClone(scenario.pv),
    ...(spec.soilingOverride !== null ? { soiling_loss: spec.soilingOverride } : {}),
    ...(spec.shadingOverride !== null ? { shading_profile: spec.shadingOverride } : {}),
  };
  const grid = createStepGrid(parseInstant(spec.start), scenario.simulation.timestep_minutes, 1440);
  let previousOrientation;
  let grossAcWh = 0;
  let expectedClearAcWh = 0;
  let actuatorWh = 0;
  let slews = 0;
  let cloudLossWh = 0;
  let heatLossWh = 0;
  let soilingLossWh = 0;
  let shadingLossWh = 0;
  let clippingLossWh = 0;

  for (let index = 0; index < grid.stepCount; index += 1) {
    const step = stepAt(grid, index);
    const sun = solarPositionAt(step.start, scenario.site);
    const clear = estimateClearSkyIrradiance(sun.elevation_deg);
    const weather = {
      instant: step.start,
      ambientTemperature: celsius(spec.ambientC),
      globalHorizontalIrradianceWm2: clear.globalHorizontalIrradianceWm2 * spec.irradianceScale,
      directNormalIrradianceWm2: clear.directNormalIrradianceWm2 * spec.irradianceScale,
      diffuseHorizontalIrradianceWm2: clear.diffuseHorizontalIrradianceWm2 * spec.irradianceScale,
      windSpeedMps: spec.windMps,
      provenance: 'S',
    };
    const out = calculatePvSystemStep({
      system: pv,
      inverter: scenario.inverter,
      step,
      site: scenario.site,
      weather,
      systemDerate: 1,
      previousOrientation,
      clearSkyWeather: clear,
    });
    previousOrientation = {
      tilt_deg: out.tracker.tilt_deg,
      azimuth_deg: out.tracker.azimuth_deg,
      stowed: out.tracker.stowed,
    };
    if (out.tracker.moved) slews += 1;
    grossAcWh += out.losses.grossAcEnergy;
    expectedClearAcWh += out.losses.expectedClearSkyAcEnergy;
    actuatorWh += out.losses.actuatorLoss;
    cloudLossWh += out.losses.cloudLoss;
    heatLossWh += out.losses.temperatureLoss;
    soilingLossWh += out.losses.soilingLoss;
    shadingLossWh += out.losses.shadingLoss;
    clippingLossWh += out.losses.clippingLoss;
  }

  return {
    grossAcWh,
    expectedClearAcWh,
    actuatorWh,
    netAfterActuatorWh: grossAcWh - actuatorWh,
    slews,
    lossesWh: {
      cloudLossWh,
      heatLossWh,
      soilingLossWh,
      shadingLossWh,
      clippingLossWh,
    },
  };
}

const comparisons = CASES.map((spec) => {
  const fixed = evaluateDay(fixedScenario, spec);
  const tracking = evaluateDay(trackingScenario, spec);
  const netGainPercent =
    ((tracking.netAfterActuatorWh - fixed.netAfterActuatorWh) / fixed.netAfterActuatorWh) * 100;
  return {
    id: spec.id,
    label: spec.label,
    fixed,
    tracking,
    grossDeltaWh: tracking.grossAcWh - fixed.grossAcWh,
    netDeltaWh: tracking.netAfterActuatorWh - fixed.netAfterActuatorWh,
    netGainPercent,
  };
});

const report = {
  experiment: 'EXP-002',
  question:
    'Does single-axis roof tracking increase net AC energy after actuator consumption relative to fixed 30-degree tilt across clear, cloudy, hot, and dusty/shaded days?',
  engine: { name: ENGINE_NAME, version: ENGINE_VERSION },
  scenarios: {
    fixed: {
      id: fixedScenario.id,
      path: 'scenarios/tunis-typical-v1.json',
      sha256: createHash('sha256').update(fixedBytes).digest('hex'),
    },
    tracking: {
      id: trackingScenario.id,
      path: 'scenarios/tunis-tracking-v1.json',
      sha256: createHash('sha256').update(trackingBytes).digest('hex'),
    },
  },
  comparisons,
};

await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`wrote ${outputPath}`);
for (const row of comparisons) {
  console.log(
    `${row.id}: fixed=${(row.fixed.netAfterActuatorWh / 1000).toFixed(3)} kWh, ` +
      `tracking=${(row.tracking.netAfterActuatorWh / 1000).toFixed(3)} kWh ` +
      `(actuator=${row.tracking.actuatorWh.toFixed(2)} Wh, netGain=${row.netGainPercent >= 0 ? '+' : ''}${row.netGainPercent.toFixed(2)}%)`,
  );
}
