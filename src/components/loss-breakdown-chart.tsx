'use client';

import { useSyncExternalStore } from 'react';
import type { VerticalSliceStepSnapshot } from '@dar-chams/engine';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

const subscribeNoop = () => () => undefined;

interface LossBreakdownChartProps {
  readonly steps: readonly VerticalSliceStepSnapshot[];
  readonly activeIndex: number;
}

export function LossBreakdownChart({ steps, activeIndex }: LossBreakdownChartProps) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );

  const data = steps.map((step) => ({
    time: step.localTimeLabel,
    expectedWh: Number(step.lossesWh.expectedClearSkyAcWh.toFixed(1)),
    actualWh: Number(step.lossesWh.actualAcWh.toFixed(1)),
    cloudWh: Number(step.lossesWh.cloudLossWh.toFixed(1)),
    soilingWh: Number(step.lossesWh.soilingLossWh.toFixed(1)),
    shadingWh: Number(step.lossesWh.shadingLossWh.toFixed(1)),
    thermalWh: Number(step.lossesWh.temperatureLossWh.toFixed(1)),
    clippingWh: Number(step.lossesWh.clippingLossWh.toFixed(1)),
  }));

  const activeTime = steps[activeIndex]?.localTimeLabel;

  return (
    <div className="border border-rule bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="font-mono text-[11px] tracking-[0.12em] text-muted uppercase">
            Task 03.5 / 04A.1 · Expected Clear-Sky vs Actual &amp; Loss Breakdown
          </p>
          <h3 className="mt-1 font-display text-lg text-ink">
            24h step PV energy &amp; attributed losses (Wh / step)
          </h3>
        </div>
        <span className="border border-rule px-2 py-0.5 font-mono text-[10px] text-ink2 uppercase">
          MET-14 · MET-18 · MET-19 · MET-22 · MET-24 · Class S / D (Simulated)
        </span>
      </div>

      <div className="h-72 w-full">
        {mounted ? (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 10, right: 16, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--rule)" />
              <XAxis dataKey="time" minTickGap={28} tick={{ fontSize: 11, fill: 'var(--muted)' }} />
              <YAxis tick={{ fontSize: 11, fill: 'var(--muted)' }} unit=" Wh" width={64} />
              <Tooltip
                contentStyle={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--rule2)',
                  fontSize: '12px',
                  color: 'var(--ink)',
                }}
              />
              <Legend wrapperStyle={{ fontSize: '11px' }} />
              <Bar dataKey="cloudWh" name="Cloud loss (Wh)" stackId="loss" fill="#6b7a8c" />
              <Bar
                dataKey="soilingWh"
                name="Dust/soiling loss (Wh)"
                stackId="loss"
                fill="#b26b00"
              />
              <Bar dataKey="shadingWh" name="Shading loss (Wh)" stackId="loss" fill="#b02a52" />
              <Bar dataKey="thermalWh" name="Thermal derate (Wh)" stackId="loss" fill="#efa51a" />
              <Bar
                dataKey="clippingWh"
                name="Clipping/curtail (Wh)"
                stackId="loss"
                fill="#0f7b6c"
              />
              <Line
                type="monotone"
                dataKey="expectedWh"
                name="Expected clear-sky AC (Wh)"
                stroke="#1456a0"
                strokeWidth={2}
                dot={false}
                strokeDasharray="4 3"
              />
              <Line
                type="monotone"
                dataKey="actualWh"
                name="Delivered PV AC (Wh)"
                stroke="#0e1b2c"
                strokeWidth={2}
                dot={false}
              />
              {activeTime ? (
                <ReferenceLine x={activeTime} stroke="#b02a52" strokeWidth={2} />
              ) : null}
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex h-full items-center justify-center border border-rule bg-inset font-mono text-xs text-muted">
            Loading 03.5 loss-breakdown chart…
          </div>
        )}
      </div>
    </div>
  );
}
