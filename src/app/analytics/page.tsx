import type { Metadata } from 'next';
import { PageIntro } from '@/components/page-intro';
import { Phase07AnalyticsPanel } from '@/components/phase07-analytics-panel';
import { PlannedItems } from '@/components/planned-items';
import { VALIDATED_SCENARIOS } from '@/lib/scenarios-loader';

export const metadata: Metadata = {
  title: 'Analytics',
};

const ANALYTICS_NOTES = [
  {
    title: 'What-went-wrong attribution (07.5)',
    detail:
      'Compares clear-sky and modeled AC production against realized generation to attribute exact kWh lost across cloud cover, soiling, shading, thermal derating, clipping, and tracker stow.',
    refs: ['FR-ANM-03', 'FR-PV-10'],
  },
  {
    title: 'Observable anomaly detection (AC-08)',
    detail:
      'Flags persistent PV underproduction, abnormal load spikes, SOC inconsistencies, and calm-day tracker faults strictly from observable streams with explicit false-positive caveats.',
    refs: ['FR-ANM-01', 'FR-ANM-02', 'FR-SIM-08'],
  },
  {
    title: 'Paired policy benchmarks',
    detail:
      'Runs baseline, forecast-aware scheduler, and branch-and-bound oracle on identical FNV-1a checksummed inputs while keeping unverified tariffs disabled.',
    refs: ['FR-EMS-09', 'FR-EMS-11'],
  },
];

export default function AnalyticsPage() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-10">
      <PageIntro
        eyebrow="Phase 07 · Diagnostics & Evaluation"
        title="Analytics"
        lede="Clear-sky vs. actual PV root-cause attribution, observable fault-injection evaluation, and manifest-locked paired policy comparisons."
        refs={['FR-ANM-01', 'FR-ANM-02', 'FR-ANM-03', 'FR-EMS-09', 'FR-EMS-11', 'AC-08']}
      />
      <Phase07AnalyticsPanel scenarios={VALIDATED_SCENARIOS} />
      <div className="mt-10">
        <PlannedItems items={ANALYTICS_NOTES} />
      </div>
    </main>
  );
}
