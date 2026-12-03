import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Scenario } from '@dar-chams/engine';
import {
  IndexedDbWeatherCache,
  buildBrowserWeatherQuery,
  loadBrowserOpenMeteoWeather,
} from './indexeddb-weather-cache.ts';

const TYPICAL_SCENARIO = JSON.parse(
  readFileSync(join(process.cwd(), 'scenarios', 'tunis-typical-v1.json'), 'utf8'),
) as Scenario;

/** Minimal async IndexedDB mock reproducing persistent get/put/upgrade across instances. */
function createMockIdbFactory(): IDBFactory {
  const stores = new Map<string, Map<string, unknown>>();
  return {
    open(name: string) {
      const listeners: Record<string, ((ev: Event) => void) | null> = {
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      let storeNames: string[] = [];
      const db = {
        get objectStoreNames() {
          return {
            contains: (storeName: string) => storeNames.includes(storeName),
          } as unknown as DOMStringList;
        },
        createObjectStore(storeName: string) {
          if (!stores.has(`${name}:${storeName}`)) {
            stores.set(`${name}:${storeName}`, new Map());
          }
          storeNames = [...storeNames, storeName];
          return {} as IDBObjectStore;
        },
        transaction(storeName: string) {
          const map = stores.get(`${name}:${storeName}`) ?? new Map<string, unknown>();
          stores.set(`${name}:${storeName}`, map);
          return {
            objectStore() {
              return {
                get(key: string) {
                  const req: Record<string, unknown> = { result: undefined, error: null };
                  queueMicrotask(() => {
                    req.result = map.has(key) ? structuredClone(map.get(key)) : undefined;
                    if (typeof req.onsuccess === 'function') {
                      (req.onsuccess as (ev: Event) => void)(new Event('success'));
                    }
                  });
                  return req as unknown as IDBRequest;
                },
                put(record: { key: string; value: unknown }) {
                  const req: Record<string, unknown> = { result: record.key, error: null };
                  queueMicrotask(() => {
                    map.set(record.key, structuredClone(record));
                    if (typeof req.onsuccess === 'function') {
                      (req.onsuccess as (ev: Event) => void)(new Event('success'));
                    }
                  });
                  return req as unknown as IDBRequest;
                },
              } as unknown as IDBObjectStore;
            },
          } as unknown as IDBTransaction;
        },
        close() {},
      } as unknown as IDBDatabase;

      const req = {
        result: db,
        error: null,
        set onupgradeneeded(fn: ((ev: IDBVersionChangeEvent) => void) | null) {
          listeners.onupgradeneeded = fn as ((ev: Event) => void) | null;
        },
        set onsuccess(fn: ((ev: Event) => void) | null) {
          listeners.onsuccess = fn;
        },
        set onerror(fn: ((ev: Event) => void) | null) {
          listeners.onerror = fn;
        },
      };
      queueMicrotask(() => {
        if (!stores.has(`${name}:snapshots`) && listeners.onupgradeneeded) {
          listeners.onupgradeneeded(new Event('upgradeneeded'));
        }
        if (listeners.onsuccess) listeners.onsuccess(new Event('success'));
      });
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

function buildProviderPayload(startEpochMs: number, hours = 30) {
  const times: number[] = [];
  const temp: number[] = [];
  const ghi: number[] = [];
  const dni: number[] = [];
  const dhi: number[] = [];
  const wind: number[] = [];
  for (let h = -2; h <= hours; h += 1) {
    times.push((startEpochMs + h * 3_600_000) / 1000);
    temp.push(21 + (h % 8));
    ghi.push(Math.max(0, 600 - Math.abs(h - 12) * 40));
    dni.push(Math.max(0, 500 - Math.abs(h - 12) * 35));
    dhi.push(80);
    wind.push(2.5);
  }
  return {
    hourly: {
      time: times,
      temperature_2m: temp,
      shortwave_radiation: ghi,
      direct_normal_irradiance: dni,
      diffuse_radiation: dhi,
      wind_speed_10m: wind,
    },
  };
}

describe('07.1 Browser Open-Meteo adapter & IndexedDB persistent cache', () => {
  it('persists live Open-Meteo snapshots in IndexedDB and falls back gracefully on HTTP 429 rate-limit / offline', async () => {
    const idbFactory = createMockIdbFactory();
    const query = buildBrowserWeatherQuery(TYPICAL_SCENARIO, { horizonHours: 24 });

    const onlineResult = await loadBrowserOpenMeteoWeather({
      scenario: TYPICAL_SCENARIO,
      query,
      cache: new IndexedDbWeatherCache({ idbFactory }),
      fetch: async () =>
        new Response(JSON.stringify(buildProviderPayload(query.grid.start)), { status: 200 }),
    });
    expect(onlineResult.source).toBe('provider');
    expect(onlineResult.provenanceClass).toBe('X');
    expect(onlineResult.cacheBackend).toBe('indexeddb');
    expect(onlineResult.rateLimited).toBe(false);
    expect(onlineResult.frames).toHaveLength(96);

    // New IndexedDB cache instance (simulating page refresh) hits stored snapshot when HTTP 429 arrives.
    const rateLimitedResult = await loadBrowserOpenMeteoWeather({
      scenario: TYPICAL_SCENARIO,
      query,
      cache: new IndexedDbWeatherCache({ idbFactory }),
      fetch: async () => new Response('Rate limited', { status: 429 }),
    });
    expect(rateLimitedResult.source).toBe('cached');
    expect(rateLimitedResult.provenanceClass).toBe('X');
    expect(rateLimitedResult.rateLimited).toBe(true);
    expect(rateLimitedResult.fallbackEvent).toMatchObject({
      kind: 'weather-fallback',
      from: 'open-meteo',
      to: 'cached',
    });
    expect(rateLimitedResult.frames).toEqual(onlineResult.frames);
  });

  it('degrades deterministically to synthetic weather when IndexedDB is unavailable and network is offline', async () => {
    const offlineFirst = await loadBrowserOpenMeteoWeather({
      scenario: TYPICAL_SCENARIO,
      cache: new IndexedDbWeatherCache({ idbFactory: null }),
      horizonHours: 24,
      fetch: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect(offlineFirst.source).toBe('synthetic');
    expect(offlineFirst.provenanceClass).toBe('S');
    expect(offlineFirst.cacheBackend).toBe('memory-fallback');
    expect(offlineFirst.fallbackEvent?.to).toBe('synthetic');
    expect(offlineFirst.frames).toHaveLength(96);
  });
});
