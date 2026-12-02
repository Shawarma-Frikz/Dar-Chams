'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildWokwiDownlinkCommand,
  parseWokwiReplayJsonl,
  runVerticalSlice24h,
  type Scenario,
  type WokwiTelemetryFrame,
} from '@dar-chams/engine';
import {
  connectWokwiBridge,
  DEFAULT_WOKWI_CONFIG,
  isValidTopicPrefix,
  type WokwiBridgeHandle,
} from '@/lib/hil/mqtt-bridge';
import { LossBreakdownChart } from './loss-breakdown-chart';
import { RoughHouseTwin } from './rough-house-twin';

type SliceSourceMode = 'scenario' | 'wokwi' | 'replay';

interface VerticalSliceOverviewProps {
  readonly scenarios: readonly Scenario[];
  readonly offlineReplayJsonl: string;
}

export function VerticalSliceOverview({
  scenarios,
  offlineReplayJsonl,
}: VerticalSliceOverviewProps) {
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>(
    scenarios.find((s) => s.id === 'tunis-tracking-v1')?.id ?? scenarios[0]!.id,
  );
  const [sourceMode, setSourceMode] = useState<SliceSourceMode>('scenario');
  const [stepIndex, setStepIndex] = useState(44);
  const [playing, setPlaying] = useState(false);
  const [speedMultiplier, setSpeedMultiplier] = useState<1 | 4 | 12>(4);

  const [topicPrefix, setTopicPrefix] = useState(DEFAULT_WOKWI_CONFIG.topicPrefix);
  const [downlinkEnabled, setDownlinkEnabled] = useState(false);
  const [mqttStatus, setMqttStatus] = useState<
    'disconnected' | 'connecting' | 'connected' | 'error'
  >('disconnected');
  const [mqttDetail, setMqttDetail] = useState(
    'Offline / disconnected. Paste your session random prefix or switch to Offline Replay.',
  );
  const [liveFrame, setLiveFrame] = useState<WokwiTelemetryFrame | null>(null);
  const bridgeRef = useRef<WokwiBridgeHandle | null>(null);

  const activeScenario = useMemo(
    () => scenarios.find((s) => s.id === selectedScenarioId) ?? scenarios[0]!,
    [scenarios, selectedScenarioId],
  );

  const sliceRun = useMemo(() => runVerticalSlice24h(activeScenario), [activeScenario]);

  const replayFrames = useMemo(
    () => parseWokwiReplayJsonl(offlineReplayJsonl),
    [offlineReplayJsonl],
  );

  const safeIndex = Math.min(stepIndex, sliceRun.steps.length - 1);
  const activeStep = sliceRun.steps[safeIndex]!;
  const activeReplayFrame = replayFrames[safeIndex % replayFrames.length]!;
  const displayedHilFrame =
    sourceMode === 'wokwi' ? liveFrame : sourceMode === 'replay' ? activeReplayFrame : null;

  useEffect(() => {
    if (!playing) return undefined;
    const intervalMs = Math.max(120, Math.round(800 / speedMultiplier));
    const timer = window.setInterval(() => {
      setStepIndex((prev) => (prev + 1) % sliceRun.steps.length);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [playing, speedMultiplier, sliceRun.steps.length]);

  useEffect(() => {
    if (sourceMode !== 'wokwi' && bridgeRef.current) {
      bridgeRef.current.disconnect();
      bridgeRef.current = null;
      setMqttStatus('disconnected');
    }
  }, [sourceMode]);

  useEffect(() => {
    return () => {
      bridgeRef.current?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (sourceMode === 'wokwi' && mqttStatus === 'connected' && bridgeRef.current) {
      bridgeRef.current.publishDownlink(
        buildWokwiDownlinkCommand(activeStep, {
          enable: downlinkEnabled,
          issuedMs: activeStep.timestampMs,
        }),
      );
    }
  }, [sourceMode, mqttStatus, downlinkEnabled, activeStep]);

  function handleConnectWokwi() {
    bridgeRef.current?.disconnect();
    const handle = connectWokwiBridge(
      {
        ...DEFAULT_WOKWI_CONFIG,
        siteId: activeScenario.id,
        topicPrefix,
      },
      {
        onStatus: (status, detail) => {
          setMqttStatus(status);
          setMqttDetail(detail);
        },
        onTelemetry: (frame) => {
          setLiveFrame(frame);
        },
      },
    );
    bridgeRef.current = handle;
  }

  function handleDisconnectWokwi() {
    bridgeRef.current?.disconnect();
    bridgeRef.current = null;
    setMqttStatus('disconnected');
    setMqttDetail('Disconnected from Wokwi MQTT-over-WSS.');
  }

  return (
    <section
      aria-labelledby="vertical-slice-heading"
      className="mt-10 border border-rule bg-surface p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-rule pb-4">
        <div>
          <p className="font-mono text-[11px] tracking-[0.14em] text-muted uppercase">
            Phase 04A · Rough Vertical Slice (Engine → Loss Chart → 3D → Wokwi / Offline Replay)
          </p>
          <h2 id="vertical-slice-heading" className="mt-1 font-display text-2xl text-ink">
            24h Microgrid Vertical Slice Prototype
          </h2>
        </div>
        <span className="border border-rule px-2.5 py-1 font-mono text-[11px] text-ink2 uppercase">
          MET-91 Source ·{' '}
          {sourceMode === 'scenario'
            ? 'Scenario (S)'
            : sourceMode === 'wokwi'
              ? 'Wokwi HIL (S)'
              : 'Offline Replay (S)'}
        </span>
      </div>

      {/* Controls row: scenario, source mode, playback, scrub */}
      <div className="mt-4 grid gap-4 border-b border-rule pb-5 lg:grid-cols-3">
        <div>
          <label
            htmlFor="slice-scenario"
            className="block font-mono text-[11px] tracking-[0.12em] text-muted uppercase"
          >
            Scenario preset
          </label>
          <select
            id="slice-scenario"
            value={selectedScenarioId}
            onChange={(e) => {
              setSelectedScenarioId(e.target.value);
              setStepIndex(44);
            }}
            className="mt-1.5 w-full border border-rule2 bg-inset px-3 py-2 font-mono text-xs text-ink"
          >
            {scenarios.map((scenario) => (
              <option key={scenario.id} value={scenario.id}>
                {scenario.id} (
                {scenario.pv.tracker.mounting_mode ??
                  (scenario.pv.tracker.enabled ? 'single_axis_roof' : 'fixed')}
                )
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="slice-source-mode"
            className="block font-mono text-[11px] tracking-[0.12em] text-muted uppercase"
          >
            Data / HIL mode (MET-91 · C)
          </label>
          <select
            id="slice-source-mode"
            value={sourceMode}
            onChange={(e) => setSourceMode(e.target.value as SliceSourceMode)}
            className="mt-1.5 w-full border border-rule2 bg-inset px-3 py-2 font-mono text-xs text-ink"
          >
            <option value="scenario">Scenario simulation (100% offline)</option>
            <option value="replay">Offline 60s JSONL replay (Wi-Fi off)</option>
            <option value="wokwi">Wokwi HIL via MQTT-over-WSS</option>
          </select>
        </div>

        <div>
          <span className="block font-mono text-[11px] tracking-[0.12em] text-muted uppercase">
            Clock · {activeStep.localTimeLabel} (Step {activeStep.index + 1}/{sliceRun.steps.length}
            )
          </span>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              className="border border-blue bg-blue-soft px-3 py-1.5 font-mono text-xs font-medium text-blue-deep uppercase"
            >
              {playing ? 'Pause' : 'Play'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPlaying(false);
                setStepIndex(0);
              }}
              className="border border-rule2 bg-inset px-3 py-1.5 font-mono text-xs text-ink uppercase"
            >
              Reset
            </button>
            {([1, 4, 12] as const).map((speed) => (
              <button
                key={speed}
                type="button"
                onClick={() => setSpeedMultiplier(speed)}
                className={`border px-2.5 py-1.5 font-mono text-xs ${
                  speedMultiplier === speed
                    ? 'border-ink bg-ink text-surface'
                    : 'border-rule2 bg-inset text-ink2'
                }`}
              >
                {speed}×
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Scrub slider */}
      <div className="mt-4">
        <label htmlFor="slice-scrub" className="flex justify-between font-mono text-xs text-ink2">
          <span>24h Scrub Timeline ({sliceRun.timezone})</span>
          <span>
            Ledger 24h residual: {sliceRun.dailyBalance.residualWh.toExponential(2)} Wh (
            {sliceRun.dailyBalance.balanced ? 'Balanced' : 'Unbalanced'})
          </span>
        </label>
        <input
          id="slice-scrub"
          type="range"
          min={0}
          max={sliceRun.steps.length - 1}
          value={safeIndex}
          onChange={(e) => {
            setPlaying(false);
            setStepIndex(Number(e.target.value));
          }}
          className="mt-2 w-full accent-blue"
        />
      </div>

      {/* KPI readouts with registered MET-nn & provenance labels */}
      <dl className="mt-5 grid gap-px border border-rule bg-rule sm:grid-cols-2 lg:grid-cols-4">
        <div className="bg-surface p-4">
          <dt className="font-mono text-[10px] text-muted uppercase">
            PV AC Power · MET-13 · S (Simulated)
          </dt>
          <dd className="mt-1 font-display text-xl text-ink">{activeStep.pvAcKw.toFixed(2)} kW</dd>
          <dd className="mt-1 font-mono text-[11px] text-ink2">
            24h clear-sky {sliceRun.totalExpectedClearSkyAcKwh.toFixed(1)} vs actual{' '}
            {sliceRun.totalActualAcKwh.toFixed(1)} kWh
          </dd>
        </div>

        <div className="bg-surface p-4">
          <dt className="font-mono text-[10px] text-muted uppercase">
            Battery SOC &amp; Stored · MET-28 / MET-29 · S
          </dt>
          <dd className="mt-1 font-display text-xl text-ink">
            {activeStep.batterySocPercent.toFixed(1)}% · {activeStep.batteryStoredKwh.toFixed(2)}{' '}
            kWh
          </dd>
          <dd className="mt-1 font-mono text-[11px] text-ink2">
            Usable: {activeStep.batteryUsableKwh.toFixed(2)} /{' '}
            {sliceRun.batterySpec.usableCapacity.toFixed(2)} kWh ({activeStep.batteryMode})
          </dd>
        </div>

        <div className="bg-surface p-4">
          <dt className="font-mono text-[10px] text-muted uppercase">
            3-Tier Dummy Load · MET-37 · S (Simulated)
          </dt>
          <dd className="mt-1 font-display text-xl text-ink">{activeStep.loadKw.toFixed(2)} kW</dd>
          <dd className="mt-1 flex flex-wrap gap-1.5 font-mono text-[10px]">
            <span className={activeStep.tiers.tier1On ? 'text-blue' : 'text-load'}>
              T1 {activeStep.tiers.tier1On ? 'ON' : 'SHED'}
            </span>
            <span className={activeStep.tiers.tier2On ? 'text-cell' : 'text-load'}>
              T2 {activeStep.tiers.tier2On ? 'ON' : 'SHED'}
            </span>
            <span className={activeStep.tiers.tier3On ? 'text-sun-ink' : 'text-load'}>
              T3 {activeStep.tiers.tier3On ? 'ON' : 'SHED'}
            </span>
          </dd>
        </div>

        <div className="bg-surface p-4">
          <dt className="font-mono text-[10px] text-muted uppercase">
            Grid Exchange · MET-45 / MET-46 / MET-47 · S
          </dt>
          <dd className="mt-1 font-display text-xl text-ink">
            {activeStep.gridImportKw > 0
              ? `↓ ${activeStep.gridImportKw.toFixed(2)} kW`
              : activeStep.gridExportKw > 0
                ? `↑ ${activeStep.gridExportKw.toFixed(2)} kW`
                : '0.00 kW'}
          </dd>
          <dd className="mt-1 font-mono text-[11px] text-ink2">
            State: {activeStep.gridState} · Tracker tilt {activeStep.trackerTiltDeg.toFixed(1)}°
          </dd>
        </div>
      </dl>

      {/* Loss breakdown chart + 3D cutaway house twin */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <LossBreakdownChart steps={sliceRun.steps} activeIndex={safeIndex} />
        <RoughHouseTwin step={activeStep} mountingMode={sliceRun.mountingMode} />
      </div>

      {/* Wokwi / Offline Replay HIL status strip */}
      <div className="mt-6 border border-rule bg-inset p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <p className="font-mono text-[11px] tracking-[0.12em] text-muted uppercase">
              Tasks 04A.3 &amp; 04A.4 · Wokwi Low-Voltage HIL (&lt;= 5V, CON-15) &amp; Offline
              Replay
            </p>
            <p className="mt-1 text-xs text-ink2">{mqttDetail}</p>
          </div>
          {sourceMode === 'wokwi' ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                value={topicPrefix}
                onChange={(e) => setTopicPrefix(e.target.value)}
                placeholder="Session MQTT topic prefix (>=8 chars)"
                aria-label="Wokwi random MQTT topic prefix"
                className="border border-rule2 bg-surface px-2.5 py-1 font-mono text-xs text-ink"
              />
              <label className="flex items-center gap-1.5 font-mono text-[11px] text-ink2">
                <input
                  type="checkbox"
                  checked={downlinkEnabled}
                  onChange={(e) => setDownlinkEnabled(e.target.checked)}
                />
                Enable &lt;=5V downlinks
              </label>
              {mqttStatus === 'connected' || mqttStatus === 'connecting' ? (
                <button
                  type="button"
                  onClick={handleDisconnectWokwi}
                  className="border border-load bg-load-soft px-3 py-1 font-mono text-xs text-load uppercase"
                >
                  Disconnect
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleConnectWokwi}
                  disabled={!isValidTopicPrefix(topicPrefix)}
                  className="border border-blue bg-blue-soft px-3 py-1 font-mono text-xs text-blue-deep uppercase disabled:opacity-50"
                >
                  Connect WSS
                </button>
              )}
            </div>
          ) : null}
        </div>

        {displayedHilFrame ? (
          <div className="mt-3 grid gap-3 border-t border-rule pt-3 font-mono text-xs text-ink sm:grid-cols-4">
            <div>
              <span className="block text-[10px] text-muted uppercase">
                MET-93 · Class {displayedHilFrame.provenance}
              </span>
              <span>Ambient: {displayedHilFrame.ambientTempC.toFixed(1)} °C</span>
            </div>
            <div>
              <span className="block text-[10px] text-muted uppercase">
                MET-94 · Class {displayedHilFrame.provenance}
              </span>
              <span>Humidity: {displayedHilFrame.relativeHumidityPct.toFixed(0)} %RH</span>
            </div>
            <div>
              <span className="block text-[10px] text-muted uppercase">
                MET-95 · Class {displayedHilFrame.provenance}
              </span>
              <span>LDR proxy: {displayedHilFrame.lightProxyUnitless} (unitless)</span>
            </div>
            <div>
              <span className="block text-[10px] text-muted uppercase">
                Seq #{displayedHilFrame.sequence} ({displayedHilFrame.sourceMode})
              </span>
              <span>
                Servo {displayedHilFrame.actuators.servoTiltDeg.toFixed(1)}° ·{' '}
                {displayedHilFrame.actuators.stowed ? 'STOWED' : 'ACTIVE'}
              </span>
            </div>
          </div>
        ) : (
          <p className="mt-3 border-t border-rule pt-3 font-mono text-[11px] text-ink2">
            Offline 60s fixture ready ({replayFrames.length} frames loaded from committed
            fixtures/wokwi-04a-60s.jsonl). Switch Data / HIL mode to Offline Replay to play without
            network.
          </p>
        )}
      </div>
    </section>
  );
}
