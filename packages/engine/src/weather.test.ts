import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  balanceDay,
  calculatePvSystemStep,
  createStepGrid,
  parseInstant,
  stepAt,
  wattHours,
} from './index.ts';
import type { Scenario, StepTerms, WeatherQuery } from './index.ts';
import {
  createOpenMeteoWeatherSource,
  createSyntheticWeather,
  MemoryWeatherCache,
} from './weather.ts';

const TYPICAL_SCENARIO = JSON.parse(
  readFileSync(
    join(fileURLToPath(new URL('../../../scenarios', import.meta.url)), 'tunis-typical-v1.json'),
    'utf8',
  ),
) as Scenario;

const query = (): WeatherQuery => ({
  site: {
    label: 'Tunis',
    latitude_deg: 36.8,
    longitude_deg: 10.18,
    altitude_m: 0,
    timezone: 'Africa/Tunis',
  },
  grid: createStepGrid(parseInstant('2026-06-21T10:00:00Z'), 30, 120),
  weather: {
    primary_source: 'open-meteo-forecast',
    historical_source: 'open-meteo-era5',
    cache_dir: 'data/weather-cache',
    refresh_hours: 6,
    fallback_order: ['cached', 'synthetic'],
  },
  seed: 42,
});

const providerResponse = (input: WeatherQuery) => {
  const start = input.grid.start;
  return {
    hourly: {
      time: [
        start - 3_600_000,
        start,
        start + 3_600_000,
        start + 7_200_000,
        start + 10_800_000,
      ].map((value) => value / 1000),
      temperature_2m: [20, 22, 24, 26, 28],
      shortwave_radiation: [100, 200, 300, 400, 500],
      direct_normal_irradiance: [80, 160, 240, 320, 400],
      diffuse_radiation: [20, 40, 60, 80, 100],
      wind_speed_10m: [1, 2, 3, 4, 5],
    },
  };
};

const jsonResponse = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200 });

describe('Open-Meteo weather adapter', () => {
  it('validates and interpolates a complete provider series onto the simulation grid', async () => {
    const input = query();
    const result = await createOpenMeteoWeatherSource({
      fetch: async () => jsonResponse(providerResponse(input)),
    }).read(input);
    expect(result.source).toBe('provider');
    expect(result.fallbackEvent).toBeNull();
    expect(result.frames).toHaveLength(input.grid.stepCount);
    expect(result.frames.map((frame) => frame.ambientTemperature)).toEqual([22, 23, 24, 25]);
    expect(result.frames.map((frame) => frame.globalHorizontalIrradianceWm2)).toEqual([
      300, 300, 400, 400,
    ]);
    expect(result.frames.every((frame) => frame.provenance === 'X')).toBe(true);
  });

  it('reuses a complete cache snapshot when the provider is unavailable', async () => {
    const input = query();
    const cache = new MemoryWeatherCache();
    const online = createOpenMeteoWeatherSource({
      cache,
      fetch: async () => jsonResponse(providerResponse(input)),
    });
    const captured = await online.read(input);
    const offline = await createOpenMeteoWeatherSource({
      cache,
      fetch: async () => {
        throw new Error('offline');
      },
    }).read(input);
    expect(offline.source).toBe('cached');
    expect(offline.frames).toEqual(captured.frames);
    expect(offline.fallbackEvent).toMatchObject({
      kind: 'weather-fallback',
      to: 'cached',
      reason: 'offline',
    });
  });

  it('rejects corrupt or incomplete cache entries and returns stable synthetic frames', async () => {
    const input = query();
    const cache = new MemoryWeatherCache();
    const source = createOpenMeteoWeatherSource({
      cache,
      fetch: async () => {
        throw new Error('offline');
      },
    });
    const first = await source.read(input);
    const replay = await source.read(input);
    expect(first.source).toBe('synthetic');
    expect(first.frames).toEqual(replay.frames);
    expect(first.frames).toEqual(createSyntheticWeather(input));
    expect(
      first.frames.every(
        (frame) => frame.provenance === 'S' && Number.isFinite(frame.globalHorizontalIrradianceWm2),
      ),
    ).toBe(true);
    expect(first.fallbackEvent?.to).toBe('synthetic');
    const corruptCache = {
      read: async () => ({ key: 'wrong-key', frames: [{ instant: 1, provenance: 'X' }] }),
      write: async () => undefined,
    };
    const corrupt = await createOpenMeteoWeatherSource({
      cache: corruptCache,
      fetch: async () => {
        throw new Error('offline');
      },
    }).read(input);
    expect(corrupt.source).toBe('synthetic');
    expect(corrupt.frames).toEqual(first.frames);
    expect(corrupt.fallbackEvent).toMatchObject({
      kind: 'weather-fallback',
      from: 'open-meteo',
      to: 'synthetic',
    });
    expect(corrupt.fallbackEvent?.reason).toContain('offline');
  });

  it('closes the AC-01 step and aggregate energy balance across cached, empty-cache, and corrupt-cache fallbacks (AC-22)', async () => {
    const input = query();
    const cache = new MemoryWeatherCache();
    await createOpenMeteoWeatherSource({
      cache,
      fetch: async () => jsonResponse(providerResponse(input)),
    }).read(input);

    const cachedFallback = await createOpenMeteoWeatherSource({
      cache,
      fetch: async () => {
        throw new Error('provider unreachable');
      },
    }).read(input);
    const emptyFallback = await createOpenMeteoWeatherSource({
      cache: new MemoryWeatherCache(),
      fetch: async () => {
        throw new Error('provider unreachable');
      },
    }).read(input);
    const corruptFallback = await createOpenMeteoWeatherSource({
      cache: {
        read: async () => ({ key: 'corrupt', frames: 'not-an-array' }),
        write: async () => undefined,
      },
      fetch: async () => {
        throw new Error('provider unreachable');
      },
    }).read(input);

    expect(cachedFallback.source).toBe('cached');
    expect(cachedFallback.frames.every((frame) => frame.provenance === 'X')).toBe(true);
    expect(cachedFallback.fallbackEvent?.to).toBe('cached');

    expect(emptyFallback.source).toBe('synthetic');
    expect(emptyFallback.frames.every((frame) => frame.provenance === 'S')).toBe(true);
    expect(emptyFallback.fallbackEvent?.to).toBe('synthetic');

    expect(corruptFallback.source).toBe('synthetic');
    expect(corruptFallback.frames.every((frame) => frame.provenance === 'S')).toBe(true);
    expect(corruptFallback.fallbackEvent?.to).toBe('synthetic');

    for (const weatherResult of [cachedFallback, emptyFallback, corruptFallback]) {
      const terms: StepTerms[] = weatherResult.frames.map((frame, index) => {
        const step = stepAt(input.grid, index);
        const pvStep = calculatePvSystemStep({
          system: TYPICAL_SCENARIO.pv,
          inverter: TYPICAL_SCENARIO.inverter,
          step,
          site: TYPICAL_SCENARIO.site,
          weather: frame,
          systemDerate: 1,
        });
        const netWh = pvStep.losses.netDeliveredEnergyWh;
        return {
          pv: pvStep.pv.dcEnergy,
          gridImport: wattHours(Math.max(0, -netWh)),
          batteryDischarge: wattHours(0),
          load: wattHours(Math.max(0, netWh)),
          batteryCharge: wattHours(0),
          gridExport: wattHours(0),
          conversionLoss: pvStep.losses.conversionLoss,
          clippingLoss: pvStep.losses.clippingLoss,
          batteryLoss: wattHours(0),
          standbyLoss: pvStep.losses.auxiliaryEnergy,
        };
      });
      const settled = balanceDay(terms);
      expect(settled.balanced).toBe(true);
    }
  });

  it('turns HTTP and malformed-data failures into visible fallback without partial frames', async () => {
    const input = query();
    const failed = await createOpenMeteoWeatherSource({
      fetch: async () => new Response('unavailable', { status: 503 }),
    }).read(input);
    const malformed = await createOpenMeteoWeatherSource({
      fetch: async () => jsonResponse({ hourly: { time: [] } }),
    }).read(input);
    expect(failed.frames).toHaveLength(input.grid.stepCount);
    expect(failed.source).toBe('synthetic');
    expect(failed.fallbackEvent?.reason).toContain('503');
    expect(malformed.source).toBe('synthetic');
    expect(malformed.fallbackEvent?.reason).toContain('invalid temperature_2m');
  });
});
