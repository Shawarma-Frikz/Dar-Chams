export type BatterySpecRow = {
  readonly metricId: string;
  readonly provenanceClass: 'C' | 'D' | 'E';
  readonly label: string;
  readonly value: string;
  readonly detail: string;
};

type BatterySpecPanelProps = {
  readonly scenarioId: string;
  readonly rows: readonly BatterySpecRow[];
};

const CLASS_BADGE: Record<BatterySpecRow['provenanceClass'], string> = {
  C: 'Configured',
  D: 'Derived',
  E: 'Inferred',
};

export function BatterySpecPanel({ scenarioId, rows }: BatterySpecPanelProps) {
  return (
    <section
      aria-labelledby="active-battery-spec-heading"
      className="mt-12 border-t border-rule pt-10"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">
            Task 04.1 · Active installation storage
          </p>
          <h2 id="active-battery-spec-heading" className="mt-2 font-display text-2xl text-ink">
            Active battery specification
          </h2>
        </div>
        <p className="font-mono text-[11px] tracking-[0.12em] text-muted uppercase">
          Scenario · {scenarioId}
        </p>
      </div>

      <dl className="mt-6 grid gap-px border border-rule bg-rule sm:grid-cols-2 lg:grid-cols-4">
        {rows.map((row) => (
          <div key={row.metricId} className="bg-surface p-5">
            <dt className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tracking-[0.12em] text-muted uppercase">
              <span>{row.label}</span>
              <span className="border border-rule px-1.5 py-0.5 text-[10px] text-ink2">
                {row.metricId} · {row.provenanceClass} ({CLASS_BADGE[row.provenanceClass]})
              </span>
            </dt>
            <dd className="mt-3 font-display text-xl text-ink">{row.value}</dd>
            <dd className="mt-2 text-xs leading-relaxed text-ink2">{row.detail}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
