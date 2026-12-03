/**
 * Phase 07.5 "what went wrong" fault attribution (`07.5`, `FR-ANM-03`, `FR-PV-10`).
 * Compares clear-sky / model PV output against realized step output to attribute exact
 * kWh lost, severity, evidence window, false-positive caveat, and root cause.
 */
import type { Scenario } from '../config/scenario.ts';
import type { WeatherFrame } from '../simulation/interfaces.ts';
import { calculatePvSystemStep, type PvSystemStepOutput } from '../solar/pv-output.ts';
import type { TrackerOrientation } from '../solar/tracker.ts';
import type { Instant } from '../time/instant.ts';
import { createDailyStepGridForScenario } from '../household/catalogue.ts';
import { stepAt } from '../time/timeline.ts';
import { createSyntheticWeather } from '../weather.ts';

export type FaultCauseKind =
  | 'cloud_cover'
  | 'soiling_dust'
  | 'shading_window'
  | 'thermal_derating'
  | 'inverter_clipping'
  | 'tracker_stow_or_fault'
  | 'unexplained_underproduction';

export type DiagnosticSeverity = 'low' | 'medium' | 'high';

export interface FaultDiagnosticRecord {
  readonly faultType: FaultCauseKind;
  readonly label: string;
  readonly kwhLost: number;
  readonly shareOfTotalLossPct: number;
  readonly severity: DiagnosticSeverity;
  readonly evidenceWindow: {
    readonly start: Instant;
    readonly end: Instant;
    readonly activeSteps: number;
  };
  readonly expectedRangeKwh: {
    readonly min: number;
    readonly max: number;
  };
  readonly actualDeliveredKwh: number;
  readonly falsePositiveCaveat: string;
  readonly rootCauseSummary: string;
}

export interface RunFaultDiagnosisResult {
  readonly scenarioId: string;
  readonly provenance: 'D';
  readonly stepCount: number;
  readonly expectedClearSkyAcKwh: number;
  readonly expectedModeledAcKwh: number;
  readonly actualGrossAcKwh: number;
  readonly totalAttributedLossKwh: number;
  readonly diagnostics: readonly FaultDiagnosticRecord[];
  readonly topRootCause: FaultDiagnosticRecord | null;
}

function classifySeverity(kwhLost: number, sharePct: number): DiagnosticSeverity {
  if (kwhLost >= 1.5 || sharePct >= 25) return 'high';
  if (kwhLost >= 0.35 || sharePct >= 8) return 'medium';
  return 'low';
}

interface BucketStats {
  whLost: number;
  activeSteps: number;
  firstInstant: Instant | null;
  lastInstant: Instant | null;
}

const emptyBucket = (): BucketStats => ({
  whLost: 0,
  activeSteps: 0,
  firstInstant: null,
  lastInstant: null,
});

function addSample(bucket: BucketStats, wh: number, start: Instant, end: Instant): void {
  if (wh <= 1e-6) return;
  bucket.whLost += wh;
  bucket.activeSteps += 1;
  if (bucket.firstInstant === null) bucket.firstInstant = start;
  bucket.lastInstant = end;
}

/**
 * Attributes exact `kWh` lost across clear-sky vs. actual PV execution for any scenario
 * (e.g. `tunis-dust-v1.json`, shaded scenarios, or trajectories with injected external shortfall).
 */
export function diagnoseScenarioFaults(input: {
  readonly scenario: Scenario;
  readonly horizonHours?: number;
  readonly weatherFrames?: readonly WeatherFrame[];
  readonly systemDerate?: number;
  readonly observedAcPowerByStepW?: readonly number[];
}): RunFaultDiagnosisResult {
  const { scenario } = input;
  const horizonHours = input.horizonHours ?? Math.min(24, scenario.simulation.horizon_hours);
  const grid = createDailyStepGridForScenario(
    scenario.simulation.start,
    scenario.simulation.timestep_minutes,
    horizonHours,
  );
  const weatherFrames =
    input.weatherFrames ??
    createSyntheticWeather({
      site: scenario.site,
      grid,
      weather: scenario.weather,
      seed: scenario.simulation.seed,
    });
  if (weatherFrames.length !== grid.stepCount) {
    throw new RangeError(
      `weatherFrames length (${weatherFrames.length}) must match grid stepCount (${grid.stepCount}).`,
    );
  }
  const systemDerate = input.systemDerate ?? 0.9;

  const buckets: Record<FaultCauseKind, BucketStats> = {
    cloud_cover: emptyBucket(),
    soiling_dust: emptyBucket(),
    shading_window: emptyBucket(),
    thermal_derating: emptyBucket(),
    inverter_clipping: emptyBucket(),
    tracker_stow_or_fault: emptyBucket(),
    unexplained_underproduction: emptyBucket(),
  };

  let expectedClearSkyAcWh = 0;
  let expectedModeledAcWh = 0;
  let actualGrossAcWh = 0;
  let prevOrientation: TrackerOrientation | undefined;

  for (let i = 0; i < grid.stepCount; i += 1) {
    const step = stepAt(grid, i);
    const out: PvSystemStepOutput = calculatePvSystemStep({
      system: scenario.pv,
      inverter: scenario.inverter,
      step,
      site: scenario.site,
      weather: weatherFrames[i]!,
      systemDerate,
      previousOrientation: prevOrientation,
    });
    prevOrientation = out.tracker;

    const eff = scenario.inverter.efficiency;
    expectedClearSkyAcWh += out.losses.expectedClearSkyAcEnergy;
    expectedModeledAcWh += out.inverter.acEnergy;

    const observedAcWh =
      input.observedAcPowerByStepW?.[i] !== undefined
        ? Math.max(0, (input.observedAcPowerByStepW[i]! * step.durationMinutes) / 60)
        : out.inverter.acEnergy;
    actualGrossAcWh += observedAcWh;

    addSample(buckets.cloud_cover, out.losses.cloudLoss * eff, step.start, step.end);
    addSample(buckets.soiling_dust, out.losses.soilingLoss * eff, step.start, step.end);
    addSample(buckets.shading_window, out.losses.shadingLoss * eff, step.start, step.end);
    addSample(buckets.thermal_derating, out.losses.temperatureLoss * eff, step.start, step.end);
    addSample(buckets.inverter_clipping, out.losses.clippingLoss, step.start, step.end);

    if (out.tracker.stowed && out.losses.clearSkyPoaWm2 > 50) {
      addSample(
        buckets.tracker_stow_or_fault,
        out.losses.actuatorLoss + Math.max(0, out.losses.systemLoss * eff * 0.25),
        step.start,
        step.end,
      );
    } else if (out.losses.actuatorLoss > 0) {
      addSample(buckets.tracker_stow_or_fault, out.losses.actuatorLoss, step.start, step.end);
    }

    const gapWh = Math.max(0, out.inverter.acEnergy - observedAcWh);
    if (gapWh > 1e-3) {
      addSample(buckets.unexplained_underproduction, gapWh, step.start, step.end);
    }
  }

  const expectedClearSkyAcKwh = expectedClearSkyAcWh / 1000;
  const expectedModeledAcKwh = expectedModeledAcWh / 1000;
  const actualGrossAcKwh = actualGrossAcWh / 1000;

  const totalAttributedLossKwh = Object.values(buckets).reduce(
    (sum, b) => sum + b.whLost / 1000,
    0,
  );
  const denomKwh = Math.max(1e-6, totalAttributedLossKwh);

  const labels: Record<
    FaultCauseKind,
    { label: string; caveat: string; describe: (kwh: number) => string }
  > = {
    cloud_cover: {
      label: 'Cloud & diffuse attenuation',
      caveat:
        'External meteorological variation (GHI/DNI below clear-sky baseline), not an array defect.',
      describe: (kwh) =>
        `Cloud cover reduced expected clear-sky AC generation by ${kwh.toFixed(3)} kWh across the window.`,
    },
    soiling_dust: {
      label: 'Panel soiling / dust deposition',
      caveat: `Attributable when configured/estimated soiling (${(scenario.pv.soiling_loss * 100).toFixed(1)}%) holds over multiple dry days; mist or haze may overlap.`,
      describe: (kwh) =>
        `Surface soiling (${(scenario.pv.soiling_loss * 100).toFixed(1)}% loss factor) caused ${kwh.toFixed(3)} kWh of preventable AC loss.`,
    },
    shading_window: {
      label: 'Near-field horizon or structural shading',
      caveat: 'Recurring geometric shading windows can partially overlap low-sun cloud transients.',
      describe: (kwh) =>
        `Active shading window(s) blocked ${kwh.toFixed(3)} kWh of AC generation during sun hours.`,
    },
    thermal_derating: {
      label: 'Module thermal derating (Tcell > 25 °C)',
      caveat: 'NOCT linear temperature estimate omits local wind-mounting ventilation refinements.',
      describe: (kwh) =>
        `Elevated cell temperatures above 25 °C STC derated AC yield by ${kwh.toFixed(3)} kWh.`,
    },
    inverter_clipping: {
      label: 'Inverter AC rating clipping',
      caveat:
        'Intentional hardware peak-shaving above inverter rated_ac_kw rather than a sensor fault.',
      describe: (kwh) =>
        `Array DC output exceeded the ${scenario.inverter.rated_ac_kw} kW AC inverter cap, clipping ${kwh.toFixed(3)} kWh.`,
    },
    tracker_stow_or_fault: {
      label: 'Tracker stow / actuator energy or fault',
      caveat:
        'High-wind safety stow protects mechanics cleanly; persistent daytime lock under calm wind indicates tracker fault.',
      describe: (kwh) =>
        `Tracker stow and actuator consumption accounted for ${kwh.toFixed(3)} kWh of energy impact.`,
    },
    unexplained_underproduction: {
      label: 'Unexplained PV underproduction (string / fault)',
      caveat:
        'Check unmodeled cloud shadow, tripped breaker, or soiled sensor before field dispatch.',
      describe: (kwh) =>
        `Observed AC delivery fell ${kwh.toFixed(3)} kWh below modeled expectation under current weather and hardware settings.`,
    },
  };

  const diagnostics: FaultDiagnosticRecord[] = [];
  for (const kind of Object.keys(buckets) as FaultCauseKind[]) {
    const b = buckets[kind];
    if (
      b.activeSteps === 0 ||
      b.whLost <= 1e-3 ||
      b.firstInstant === null ||
      b.lastInstant === null
    ) {
      continue;
    }
    const kwhLost = Math.round((b.whLost / 1000) * 10_000) / 10_000;
    const shareOfTotalLossPct = Math.round((kwhLost / denomKwh) * 10_000) / 100;
    const meta = labels[kind];
    diagnostics.push({
      faultType: kind,
      label: meta.label,
      kwhLost,
      shareOfTotalLossPct,
      severity: classifySeverity(kwhLost, shareOfTotalLossPct),
      evidenceWindow: {
        start: b.firstInstant,
        end: b.lastInstant,
        activeSteps: b.activeSteps,
      },
      expectedRangeKwh: {
        min: Math.round(expectedModeledAcKwh * 0.92 * 1000) / 1000,
        max: Math.round(expectedClearSkyAcKwh * 1000) / 1000,
      },
      actualDeliveredKwh: Math.round(actualGrossAcKwh * 1000) / 1000,
      falsePositiveCaveat: meta.caveat,
      rootCauseSummary: meta.describe(kwhLost),
    });
  }

  diagnostics.sort((a, b) => b.kwhLost - a.kwhLost);

  return {
    scenarioId: scenario.id,
    provenance: 'D',
    stepCount: grid.stepCount,
    expectedClearSkyAcKwh: Math.round(expectedClearSkyAcKwh * 10_000) / 10_000,
    expectedModeledAcKwh: Math.round(expectedModeledAcKwh * 10_000) / 10_000,
    actualGrossAcKwh: Math.round(actualGrossAcKwh * 10_000) / 10_000,
    totalAttributedLossKwh: Math.round(totalAttributedLossKwh * 10_000) / 10_000,
    diagnostics,
    topRootCause: diagnostics[0] ?? null,
  };
}
