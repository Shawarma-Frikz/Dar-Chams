import type { Metadata } from 'next';
import { percentFromStateOfCharge, resolveBatterySpec } from '@dar-chams/engine';
import { BatterySpecPanel, type BatterySpecRow } from '@/components/battery-spec-panel';
import { PageIntro } from '@/components/page-intro';
import { PlannedItems } from '@/components/planned-items';
import { CONFIGURATION } from '@/lib/config/startup';

export const metadata: Metadata = {
  title: 'Scenarios',
};

function buildBatteryRows(): BatterySpecRow[] {
  const { battery, policies } = CONFIGURATION.scenario;
  const spec = resolveBatterySpec(battery);
  const minPct = percentFromStateOfCharge(spec.minSoc).toFixed(0);
  const maxPct = percentFromStateOfCharge(spec.maxSoc).toFixed(0);
  const initPct = percentFromStateOfCharge(spec.initialSoc).toFixed(1);
  const baseReservePct = (policies.baseline.reserve_soc * 100).toFixed(0);
  const schedReservePct = (policies.scheduler.reserve_soc * 100).toFixed(0);

  return [
    {
      metricId: 'MET-101',
      provenanceClass: 'C',
      label: 'Chemistry',
      value: spec.chemistryLabel,
      detail: `Scenario code "${spec.chemistry}" on the energy-bucket storage model.`,
    },
    {
      metricId: 'MET-84',
      provenanceClass: 'C',
      label: 'Nominal capacity',
      value: `${spec.nominalCapacity.toFixed(2)} kWh`,
      detail: `${spec.nominalCapacityWh.toFixed(0)} Wh internal nameplate capacity.`,
    },
    {
      metricId: 'MET-98',
      provenanceClass: 'D',
      label: 'Usable capacity',
      value: `${spec.usableCapacity.toFixed(2)} kWh`,
      detail:
        spec.usableCapacitySource === 'configured'
          ? 'Explicitly configured inside the usable SOC window.'
          : `Derived from nominal capacity × (${minPct}%–${maxPct}% window).`,
    },
    {
      metricId: 'MET-99',
      provenanceClass: 'C',
      label: 'Initial SOC',
      value: `${initPct}%`,
      detail: `${spec.initialStoredEnergy.toFixed(2)} kWh stored (${spec.initialUsableEnergy.toFixed(2)} kWh above minimum SOC).`,
    },
    {
      metricId: 'MET-34 / MET-35',
      provenanceClass: 'C',
      label: 'Usable SOC window',
      value: `${minPct}% – ${maxPct}%`,
      detail: `Reserve targets: ${baseReservePct}% baseline, ${schedReservePct}% scheduler (MET-33).`,
    },
    {
      metricId: 'MET-85 / MET-86',
      provenanceClass: 'C',
      label: 'Charge / discharge limit',
      value: `${spec.maxChargePowerKw.toFixed(2)} / ${spec.maxDischargePowerKw.toFixed(2)} kW`,
      detail: `${spec.maxChargePower.toFixed(0)} W max charge; ${spec.maxDischargePower.toFixed(0)} W max discharge.`,
    },
    {
      metricId: 'MET-100',
      provenanceClass: 'C',
      label: 'Round-trip efficiency',
      value: `${(spec.roundTripEfficiency * 100).toFixed(1)}%`,
      detail: `${(spec.oneWayChargeEfficiency * 100).toFixed(1)}% symmetric one-way charge/discharge factor.`,
    },
    {
      metricId: 'MET-32',
      provenanceClass: 'E',
      label: 'Degradation proxy',
      value: spec.degradation.enabled
        ? `${(spec.degradation.annualCapacityFade * 100).toFixed(1)}%/yr`
        : 'Disabled',
      detail: `${spec.degradation.label}. Approximation only; never a remaining-useful-life estimate.`,
    },
  ];
}

export default function ScenariosPage() {
  const rows = buildBatteryRows();

  return (
    <>
      <PageIntro
        eyebrow="Configuration"
        title="Scenarios"
        lede="One validated JSON file per scenario, and a run manifest that names the engine version, scenario hash, seed and data provenance behind every result."
        phase="Phase 02 · 04.1 active battery spec"
        refs={['FR-SIM-10', 'FR-BAT-01', 'FR-BAT-06', 'NFR-03', 'FR-UX-06']}
      />
      <BatterySpecPanel scenarioId={CONFIGURATION.scenario.id} rows={rows} />
      <section className="mt-12 border-t border-rule pt-10">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display text-2xl text-ink">Planned contents</h2>
          <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">
            Editor and exports in Phase 09
          </p>
        </div>
        <div className="mt-6">
          <PlannedItems
            items={[
              {
                title: 'One file, no hidden defaults',
                detail:
                  'Whole-file composition, explicit required fields and strict validation before a run starts. A rejected scenario names the offending field and never falls back to a default.',
                refs: ['FR-SIM-10', 'DEC-021'],
              },
              {
                title: 'Run manifest',
                detail:
                  'Engine version, scenario hash, seed and data provenance are recorded per run, so a result can be reproduced and cited rather than described.',
                refs: ['NFR-03', 'DEC-012'],
              },
              {
                title: 'Export and print',
                detail:
                  'Runs and comparisons export to CSV and JSON, and a printable view stays traceable to scenario identifier, engine version and seed.',
                refs: ['FR-UX-08'],
              },
            ]}
          />
        </div>
      </section>
    </>
  );
}
