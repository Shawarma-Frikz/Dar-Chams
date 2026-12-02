import fs from 'node:fs';
import path from 'node:path';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { Scenario } from '@dar-chams/engine';
import { PageIntro } from '@/components/page-intro';
import { VerticalSliceOverview } from '@/components/vertical-slice-overview';
import { scenarioValidator } from '@/lib/config/validator';
import { PRIMARY_ROUTES } from '@/lib/routes';

import typicalScenarioDoc from '../../scenarios/tunis-typical-v1.json' with { type: 'json' };
import trackingScenarioDoc from '../../scenarios/tunis-tracking-v1.json' with { type: 'json' };
import dustScenarioDoc from '../../scenarios/tunis-dust-v1.json' with { type: 'json' };

export const metadata: Metadata = {
  title: 'Overview',
};

function requireValidScenario(doc: unknown): Scenario {
  const checked = scenarioValidator.check(doc);
  if (!checked.ok) {
    throw new Error('Vertical slice scenario failed validation');
  }
  return checked.scenario;
}

const SLICE_SCENARIOS: readonly Scenario[] = [
  requireValidScenario(trackingScenarioDoc),
  requireValidScenario(typicalScenarioDoc),
  requireValidScenario(dustScenarioDoc),
];

const STATUS = [
  {
    label: 'Shell and engine',
    detail:
      'A Next.js App Router static export with six routes and one navigation, and the simulation in @dar-chams/engine, a TypeScript workspace package with no React, Next.js or DOM import. Lint fails if one is added.',
    refs: 'NFR-09 · FR-SIM-01 · DEC-002',
  },
  {
    label: 'Configuration',
    detail:
      'Defaults, scenario, user settings and runtime state are separate layers. The boot scenario is validated at startup, so a bad capacity, a negative power, an impossible SOC or a field that forgot its unit stops the build with a path and a fix.',
    refs: 'FR-SIM-10 · DEC-033',
  },
  {
    label: 'Physics, storage & 04A slice',
    detail:
      'Timezones keep real DST lengths, units are branded (W, Wh, °C, 0–1 SOC), and every step settles a ten-term watt-hour ledger within ±1e-6 Wh across PV tracking, loss breakdown, battery SOC/kWh with mutual exclusion, and grid outages.',
    refs: 'FR-SIM-02 · FR-PV-09 · FR-BAT-02 · DEC-039 · DEC-054',
  },
  {
    label: 'Quality gates',
    detail:
      'npm run verify runs twelve register checks — runtime pin, registers, configuration, time, units, balance, docs, scenarios and CI — then type-check, lint, format, unit/property/AC-03 storage tests, and static production build.',
    refs: 'NFR-06 · DEC-034',
  },
];

const NOT = [
  {
    title: 'Not a controller for a real installation',
    detail: 'No plant is monitored or actuated, and no real load is switched.',
  },
  {
    title: 'Not a metered energy audit',
    detail:
      'Every value describing the installation is simulated, forecast or derived, and is labelled as such.',
  },
  {
    title: 'Not an “AI dashboard”',
    detail:
      'Rules are called rules, and a learned model is kept only if it beats a named baseline.',
  },
];

export default function OverviewPage() {
  const offlineReplayJsonl = fs.readFileSync(
    path.join(process.cwd(), 'fixtures/wokwi-04a-60s.jsonl'),
    'utf8',
  );
  const offlineReplayMetaJson = fs.readFileSync(
    path.join(process.cwd(), 'fixtures/wokwi-04a-60s.meta.json'),
    'utf8',
  );

  return (
    <>
      <PageIntro
        eyebrow="Residential solar microgrid · digital twin"
        title="A simulated house in balance."
        lede="Dar Chams (دار شمس), the house of the sun, models a photovoltaic array, battery, grid connection and household inside a deterministic engine. Scrub the rough Phase 04A vertical slice below to inspect PV tracking, 03.5 loss breakdown, battery kWh/SOC, 3D cutaway roof tilt, and Wokwi low-voltage HIL / offline replay."
      />

      <VerticalSliceOverview
        scenarios={SLICE_SCENARIOS}
        offlineReplayJsonl={offlineReplayJsonl}
        offlineReplayMetaJson={offlineReplayMetaJson}
      />

      <section className="mt-12 grid gap-8 border-b border-rule pb-12 md:grid-cols-[1fr_2fr]">
        <h2 className="font-display text-2xl text-ink">State of the build</h2>
        <dl className="grid gap-6 sm:grid-cols-2">
          {STATUS.map(({ label, detail, refs }) => (
            <div key={label}>
              <dt className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">
                {label}
              </dt>
              <dd className="mt-2 text-sm leading-relaxed text-ink2">{detail}</dd>
              <dd className="mt-3 font-mono text-[11px] tracking-[0.12em] text-muted uppercase">
                {refs}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="mt-12 border-b border-rule pb-12">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display text-2xl text-ink">Screens</h2>
          <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">
            Phase 04A live vertical slice on Overview · Full screens in Phases 08–09
          </p>
        </div>
        <ul className="mt-6 grid gap-px border border-rule bg-rule sm:grid-cols-2 lg:grid-cols-3">
          {PRIMARY_ROUTES.map((route) => {
            const current = route.href === '/';
            const body = (
              <>
                <span className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">
                  {route.phase}
                </span>
                <span className="mt-2 block font-display text-xl group-hover:text-blue">
                  {route.label}
                </span>
                <span className="mt-3 block text-sm leading-relaxed text-ink2">
                  {route.summary}
                </span>
                <span className="mt-4 block font-mono text-[11px] tracking-[0.12em] text-muted uppercase underline decoration-rule2 underline-offset-4 group-hover:decoration-blue">
                  {current ? 'Current page' : `Open ${route.label}`}
                </span>
              </>
            );

            return (
              <li key={route.href} className="bg-surface">
                {current ? (
                  <div className="h-full p-6" aria-current="page">
                    {body}
                  </div>
                ) : (
                  <Link
                    href={route.href}
                    prefetch={false}
                    className="group block h-full p-6 text-ink no-underline"
                  >
                    {body}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section className="mt-12 grid gap-8 border-b border-rule pb-12 md:grid-cols-[1fr_2fr]">
        <h2 className="font-display text-2xl text-ink">What this is not</h2>
        <ul className="grid gap-6 sm:grid-cols-3">
          {NOT.map(({ title, detail }) => (
            <li key={title}>
              <h3 className="font-display text-base text-ink">{title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-ink2">{detail}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-12 grid gap-8 md:grid-cols-[1fr_2fr]">
        <h2 className="font-display text-2xl text-ink">
          Provenance &amp; low-voltage HIL contract
        </h2>
        <div className="max-w-2xl space-y-4 leading-relaxed text-ink2">
          <p>
            Every number Dar Chams shows carries an explicit provenance class (C configured, S
            simulated, D derived) and a registered MET-nn identifier from the metric register. Wokwi
            and offline replay DHT22/ADC1 LDR values are strictly bench/light proxies (never W/m²
            irradiance or plant measurements).
          </p>
          <p>
            Low-voltage HIL downlinks (servo angle, stow, Tier 1–3 indicator proxies) stay strictly
            at &lt;= 5V (CON-15) and boot stowed/off until explicitly enabled.
          </p>
        </div>
      </section>
    </>
  );
}
