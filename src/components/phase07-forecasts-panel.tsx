'use client';

/**
 * Phase 07 interactive Forecasts workbench (`07.1`–`07.4`):
 * - Live Open-Meteo weather with IndexedDB snapshot cache & graceful offline/429 fallback
 * - Pinned browser `onnxruntime-web` PV & Load 24h forecasting vs. persistence & time-of-day baselines
 * - Horizon accuracy (MAE / RMSE / conditional MAPE / AC-07 skill) and model-health monitor
 */
import { useEffect, useMemo, useState } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  calculatePvSystemStep,
  createDailyStepGridForScenario,
  forecastPersistenceBaseline,
  forecastTimeOfDayBaseline,
  instantEpochMilliseconds,
  instantFromEpochMilliseconds,
  simulateHouseholdLoadTrace,
  stepAt,
  watts,
  type DatasetManifest,
  type LoadForecastSeries,
  type ModelHealthSnapshot,
  type PvForecastSeries,
  type Scenario,
  type WeatherFrame,
} from '@dar-chams/engine';
import {
  fetchVerifiedModelRegistry,
  runLoadForecastInference,
  runPvForecastInference,
  type OnnxRegistryDocument,
} from '@/lib/forecast/onnx-runner';
import {
  loadBrowserOpenMeteoWeather,
  type BrowserWeatherLoadResult,
} from '@/lib/weather/indexeddb-weather-cache';

interface Props {
  readonly scenarios: readonly Scenario[];
  readonly registry: OnnxRegistryDocument;
  readonly datasetManifest: DatasetManifest;
}

export function Phase07ForecastsPanel({ scenarios, registry, datasetManifest }: Props) {
  const [scenarioId, setScenarioId] = useState(scenarios[0]!.id);
  const [alignToday, setAlignToday] = useState(false);
  const [weatherState, setWeatherState] = useState<BrowserWeatherLoadResult | null>(null);
  const [weatherBusy, setWeatherBusy] = useState(false);

  const [onnxStatus, setOnnxStatus] = useState<'loading' | 'ready' | 'fallback'>('loading');
  const [onnxNote, setOnnxNote] = useState('Loading verified /models/*.onnx artifacts…');
  const [pvForecast, setPvForecast] = useState<PvForecastSeries | null>(null);
  const [loadForecast, setLoadForecast] = useState<LoadForecastSeries | null>(null);
  const [pvHealth, setPvHealth] = useState<ModelHealthSnapshot | null>(null);
  const [loadHealth, setLoadHealth] = useState<ModelHealthSnapshot | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<'pv_ac_watts' | 'load_watts'>('pv_ac_watts');

  const scenario = useMemo(
    () => scenarios.find((s) => s.id === scenarioId) ?? scenarios[0]!,
    [scenarios, scenarioId],
  );

  const pvDescriptor = useMemo(
    () => registry.models.find((m) => m.target === 'pv_ac_watts')!,
    [registry],
  );
  const loadDescriptor = useMemo(
    () => registry.models.find((m) => m.target === 'load_watts')!,
    [registry],
  );

  const applyPipelineResult = (res: {
    weatherRes: BrowserWeatherLoadResult;
    status: 'ready' | 'fallback';
    note: string;
    pvForecast: PvForecastSeries;
    loadForecast: LoadForecastSeries;
    pvHealth: ModelHealthSnapshot | null;
    loadHealth: ModelHealthSnapshot | null;
  }) => {
    setWeatherState(res.weatherRes);
    setOnnxStatus(res.status);
    setOnnxNote(res.note);
    setPvForecast(res.pvForecast);
    setLoadForecast(res.loadForecast);
    setPvHealth(res.pvHealth);
    setLoadHealth(res.loadHealth);
    setWeatherBusy(false);
  };

  const executePipeline = async () => {
    const weatherRes = await loadBrowserOpenMeteoWeather({
      scenario,
      horizonHours: 25,
      alignStartToUtcNow: alignToday,
    });

    const grid = createDailyStepGridForScenario(
      new Date(instantEpochMilliseconds(weatherRes.query.grid.start)).toISOString(),
      60,
      25,
    );
    const frames: WeatherFrame[] = [];
    const ratio = Math.max(1, Math.round(weatherRes.frames.length / 25));
    for (let h = 0; h < 25; h += 1) {
      const frame = weatherRes.frames[Math.min(weatherRes.frames.length - 1, h * ratio)]!;
      frames.push({ ...frame, instant: stepAt(grid, h).start });
    }
    const originInstant = stepAt(grid, 0).start;
    const forecastFrames = frames.slice(1, 25);

    const originPv = calculatePvSystemStep({
      system: scenario.pv,
      inverter: scenario.inverter,
      step: stepAt(grid, 0),
      site: scenario.site,
      weather: frames[0]!,
      systemDerate: 0.9,
    }).inverter.acPower;

    const loadTrace = simulateHouseholdLoadTrace(
      scenario.household,
      grid,
      scenario.site.timezone,
      scenario.simulation.seed,
    );
    const originLoad = loadTrace.steps[0]?.totalLoadWatts ?? watts(350);

    let pvSess = null;
    let loadSess = null;
    let status: 'ready' | 'fallback' = 'fallback';
    let note = '';
    try {
      const loaded = await fetchVerifiedModelRegistry();
      pvSess = loaded.pvSession;
      loadSess = loaded.loadSession;
      status = 'ready';
      note = `Verified ONNX artifacts (PV ${loaded.pvSession.observedSha256.slice(0, 10)}…, Load ${loaded.loadSession.observedSha256.slice(0, 10)}…) via onnxruntime-web.`;
    } catch (err) {
      status = 'fallback';
      note = `ONNX runtime unavailable (${err instanceof Error ? err.message : String(err)}); falling back cleanly to causal baseline.`;
    }

    const [pvRes, loadRes] = await Promise.all([
      runPvForecastInference({
        session: pvSess,
        descriptor: pvDescriptor,
        scenario,
        originInstant,
        pvLag0W: originPv,
        pvLag1hW: originPv,
        forecastFrames,
      }),
      runLoadForecastInference({
        session: loadSess,
        descriptor: loadDescriptor,
        scenario,
        originInstant,
        loadLag0W: originLoad,
        loadLag1hW: originLoad,
        loadLag24hW: originLoad,
        loadSameHourHistMeanW: originLoad,
        dailyMeanLoadW: originLoad,
        forecastFrames,
      }),
    ]);

    return {
      weatherRes,
      status,
      note,
      pvForecast: pvRes.forecast,
      loadForecast: loadRes.forecast,
      pvHealth: pvRes.health,
      loadHealth: loadRes.health,
    };
  };

  useEffect(() => {
    let cancelled = false;
    void executePipeline()
      .then((res) => {
        if (!cancelled) applyPipelineResult(res);
      })
      .catch(() => {
        if (!cancelled) setWeatherBusy(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario, alignToday, pvDescriptor, loadDescriptor]);

  const handleManualRefresh = () => {
    setWeatherBusy(true);
    void executePipeline()
      .then(applyPipelineResult)
      .catch(() => setWeatherBusy(false));
  };

  const activeDescriptor = selectedTarget === 'pv_ac_watts' ? pvDescriptor : loadDescriptor;

  const chartData = useMemo(() => {
    const activeSeries = selectedTarget === 'pv_ac_watts' ? pvForecast : loadForecast;
    if (!activeSeries) return [];
    const originW = activeSeries.points[0]?.predictedWatts ?? watts(0);
    const persist = forecastPersistenceBaseline({
      originInstant: activeSeries.issueInstant,
      originObservedWatts: originW,
      targetInstants: activeSeries.points.map((p) => ({
        horizonHours: p.horizonHours,
        instant: p.targetInstant,
      })),
    });
    const historySeed = activeSeries.points.map((p, idx) => ({
      instant: instantFromEpochMilliseconds(
        instantEpochMilliseconds(activeSeries.issueInstant) - (idx + 1) * 3_600_000,
      ),
      watts: p.predictedWatts,
    }));
    const tod = forecastTimeOfDayBaseline({
      originInstant: activeSeries.issueInstant,
      history:
        historySeed.length > 0
          ? historySeed
          : [{ instant: activeSeries.issueInstant, watts: originW }],
      timezone: scenario.site.timezone,
      targetInstants: activeSeries.points.map((p) => ({
        horizonHours: p.horizonHours,
        instant: p.targetInstant,
      })),
    });

    return activeSeries.points.map((pt, idx) => ({
      horizon: `+${pt.horizonHours}h`,
      onnxWatts: Math.round(pt.predictedWatts),
      persistenceWatts: Math.round(persist.points[idx]!.predictedWatts),
      todWatts: Math.round(tod.points[idx]!.predictedWatts),
    }));
  }, [selectedTarget, pvForecast, loadForecast, scenario.site.timezone]);

  const activeHealth = selectedTarget === 'pv_ac_watts' ? pvHealth : loadHealth;

  return (
    <section className="mt-10 space-y-6">
      <div className="rounded-lg border border-rule bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="font-mono text-xs tracking-wider text-muted uppercase">
              07.1 · Live Open-Meteo &amp; IndexedDB Cache
            </p>
            <h2 className="mt-1 font-display text-lg font-medium text-ink">
              Weather provenance &amp; 24h ONNX browser forecast
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Forecast scenario"
              value={scenarioId}
              onChange={(e) => setScenarioId(e.target.value)}
              className="bg-paper rounded border border-rule px-3 py-1.5 text-xs text-ink"
            >
              {scenarios.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={alignToday}
                onChange={(e) => setAlignToday(e.target.checked)}
              />
              Align to today UTC (live API window)
            </label>
            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={weatherBusy}
              className="bg-paper rounded border border-rule px-3 py-1.5 font-mono text-xs text-ink hover:border-ink disabled:opacity-50"
            >
              {weatherBusy ? 'Refreshing…' : 'Refresh weather + ONNX'}
            </button>
          </div>
        </div>

        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <div className="bg-paper rounded border border-rule p-3">
            <div className="font-mono text-[11px] text-muted uppercase">Weather Source (AC-22)</div>
            <div className="mt-1 text-sm font-medium text-ink">
              {weatherState?.provenanceLabel ?? 'Loading…'}
            </div>
            <div className="mt-1 font-mono text-[11px] text-muted">
              Cache: {weatherState?.cacheBackend ?? '—'}
              {weatherState?.rateLimited ? ' · HTTP 429 rate-limited' : ''}
            </div>
            {weatherState?.warning ? (
              <div className="mt-1 text-xs text-sun-ink">{weatherState.warning}</div>
            ) : null}
          </div>

          <div className="bg-paper rounded border border-rule p-3">
            <div className="font-mono text-[11px] text-muted uppercase">
              ONNX Runtime (FR-FCT-06)
            </div>
            <div className="mt-1 text-sm font-medium text-ink">
              {onnxStatus === 'ready'
                ? 'Verified onnxruntime-web (CPU/WASM)'
                : onnxStatus === 'loading'
                  ? 'Initializing runtime…'
                  : 'Baseline fallback active'}
            </div>
            <div className="mt-1 font-mono text-[11px] text-muted">{onnxNote}</div>
          </div>

          <div className="bg-paper rounded border border-rule p-3">
            <div className="font-mono text-[11px] text-muted uppercase">
              Dataset Disclosure (FR-FCT-07)
            </div>
            <div className="mt-1 text-sm font-medium text-ink">
              100% synthetic ({datasetManifest.datasetId})
            </div>
            <div className="mt-1 font-mono text-[11px] text-muted">
              {datasetManifest.totalRows} chronological rows · measurementClaim=false
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-rule bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-mono text-xs text-muted uppercase">
              F · Forecast (provenance=&apos;F&apos; · issue + 1–24 h)
            </p>
            <h3 className="mt-1 font-display text-base font-medium text-ink">
              {selectedTarget === 'pv_ac_watts'
                ? 'PV AC Power Forecast (W)'
                : 'Household Load Forecast (W)'}
            </h3>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setSelectedTarget('pv_ac_watts')}
              className={`rounded border px-3 py-1 font-mono text-xs ${
                selectedTarget === 'pv_ac_watts'
                  ? 'bg-paper border-ink text-ink'
                  : 'border-rule text-muted'
              }`}
            >
              PV Target ({pvDescriptor.modelId})
            </button>
            <button
              type="button"
              onClick={() => setSelectedTarget('load_watts')}
              className={`rounded border px-3 py-1 font-mono text-xs ${
                selectedTarget === 'load_watts'
                  ? 'bg-paper border-ink text-ink'
                  : 'border-rule text-muted'
              }`}
            >
              Load Target ({loadDescriptor.modelId})
            </button>
          </div>
        </div>

        <div className="mt-4 h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" opacity={0.25} />
              <XAxis dataKey="horizon" tick={{ fontSize: 11 }} />
              <YAxis unit=" W" tick={{ fontSize: 11 }} />
              <Tooltip />
              <Legend />
              <Line
                type="monotone"
                dataKey="onnxWatts"
                name={`F · ONNX ${activeDescriptor.algorithm} (dashed)`}
                stroke="#d97706"
                strokeWidth={2}
                strokeDasharray="6 4"
                dot={false}
              />
              <Line
                type="monotone"
                dataKey="todWatts"
                name="Time-of-day baseline (W)"
                stroke="#2563eb"
                strokeWidth={1.5}
                dot={false}
              />
              <Line
                type="monotone"
                dataKey="persistenceWatts"
                name="Persistence baseline (W)"
                stroke="#6b7280"
                strokeWidth={1}
                dot={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-rule bg-surface p-5">
          <p className="font-mono text-xs text-muted uppercase">
            07.2–07.3 · Held-Out Test Skill (AC-07 &amp; FR-FCT-05)
          </p>
          <p className="mt-1 text-xs text-muted">{activeDescriptor.retentionGate.reason}</p>
          <div className="mt-3 max-h-64 overflow-y-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-rule text-muted">
                  <th className="py-1.5">H</th>
                  <th className="py-1.5">N</th>
                  <th className="py-1.5">MAE (W)</th>
                  <th className="py-1.5">RMSE (W)</th>
                  <th className="py-1.5">MAPE</th>
                  <th className="py-1.5">Skill vs Base</th>
                </tr>
              </thead>
              <tbody>
                {activeDescriptor.metricsByHorizon.map((m) => (
                  <tr key={m.horizonHours} className="border-b border-rule/50">
                    <td className="py-1">+{m.horizonHours}h</td>
                    <td className="py-1">{m.sampleCount}</td>
                    <td className="py-1">{m.maeWatts.toFixed(1)}</td>
                    <td className="py-1">{m.rmseWatts.toFixed(1)}</td>
                    <td className="py-1">
                      {m.mapePct === null ? 'n/a' : `${m.mapePct.toFixed(1)}%`}
                    </td>
                    <td className="py-1">{(m.skillScoreVsBaseline * 100).toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-lg border border-rule bg-surface p-5">
          <p className="font-mono text-xs text-muted uppercase">
            07.4 · Model-Health &amp; Drift Monitor (read-only on test/inference)
          </p>
          {activeHealth ? (
            <dl className="mt-3 grid grid-cols-2 gap-3 font-mono text-xs">
              <div className="bg-paper rounded border border-rule p-2.5">
                <dt className="text-muted">Status</dt>
                <dd className="mt-0.5 text-sm font-medium text-ink">{activeHealth.status}</dd>
              </div>
              <div className="bg-paper rounded border border-rule p-2.5">
                <dt className="text-muted">Version / Schema</dt>
                <dd className="mt-0.5 text-ink">
                  v{activeHealth.modelVersion} · {activeHealth.preprocessingVersion}
                </dd>
              </div>
              <div className="bg-paper rounded border border-rule p-2.5">
                <dt className="text-muted">Out-of-bounds / Missing</dt>
                <dd className="mt-0.5 text-ink">
                  {activeHealth.outOfBoundsFeatureCount} / {activeHealth.missingValueCount}
                </dd>
              </div>
              <div className="bg-paper rounded border border-rule p-2.5">
                <dt className="text-muted">Fallback Frequency</dt>
                <dd className="mt-0.5 text-ink">
                  {(activeHealth.fallbackFrequency * 100).toFixed(1)}% ({activeHealth.fallbackCount}
                  /{activeHealth.totalPredictions})
                </dd>
              </div>
              <div className="bg-paper col-span-2 rounded border border-rule p-2.5">
                <dt className="text-muted">Artifact SHA-256 Verified</dt>
                <dd className="mt-0.5 text-[11px] break-all text-ink">
                  {activeHealth.artifactVerified ? 'VERIFIED' : 'MISMATCH'} ·{' '}
                  {activeHealth.artifactSha256}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="mt-3 text-xs text-muted">
              Fallback active (`baseline-fallback`); ONNX artifact health requires an active ONNX
              session.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
