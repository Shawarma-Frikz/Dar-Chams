import type { Metadata } from 'next';
import type { DatasetManifest } from '@dar-chams/engine';
import { PageIntro } from '@/components/page-intro';
import { Phase07ForecastsPanel } from '@/components/phase07-forecasts-panel';
import { PlannedItems } from '@/components/planned-items';
import type { OnnxRegistryDocument } from '@/lib/forecast/onnx-runner';
import { VALIDATED_SCENARIOS } from '@/lib/scenarios-loader';

import datasetManifestDoc from '../../../models/dataset-manifest.json' with { type: 'json' };
import registryDoc from '../../../models/registry.json' with { type: 'json' };

export const metadata: Metadata = {
  title: 'Forecasts',
};

const FORECAST_NOTES = [
  {
    title: 'Baselines before models (07.2)',
    detail:
      'Persistence, time-of-day, and weather-driven baselines are scored strictly causally on chronological splits before any ML model is evaluated.',
    refs: ['FR-FCT-02', 'FR-FCT-04'],
  },
  {
    title: 'Pinned browser ONNX runtime (07.3)',
    detail:
      'Loads SHA-256 verified pv-forecast-v1.onnx and load-forecast-v1.onnx via pinned onnxruntime-web with identical preprocessing schemas and automatic fallback.',
    refs: ['FR-FCT-06', 'AC-07'],
  },
  {
    title: 'Conditional MAPE & model health (07.4)',
    detail:
      'Low-irradiance night windows report n/a MAPE cleanly while monitoring input ranges, missing features, rolling drift residuals, and fallback rate without test retraining.',
    refs: ['FR-FCT-05', 'AC-22'],
  },
];

export default function ForecastsPage() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <PageIntro
        eyebrow="Phase 07 · Live Weather & ML"
        title="Forecasts"
        lede="Live Open-Meteo weather with persistent IndexedDB snapshot caching, causal naïve baselines, pinned onnxruntime-web 24-hour PV/load models, and read-only drift telemetry."
        refs={['FR-FCT-01', 'FR-FCT-02', 'FR-FCT-05', 'FR-FCT-06', 'AC-07', 'AC-22']}
      />
      <Phase07ForecastsPanel
        scenarios={VALIDATED_SCENARIOS}
        registry={registryDoc as unknown as OnnxRegistryDocument}
        datasetManifest={datasetManifestDoc as unknown as DatasetManifest}
      />
      <div className="mt-10">
        <PlannedItems items={FORECAST_NOTES} />
      </div>
    </main>
  );
}
