'use client';

/**
 * Phase 07.1 · Browser Open-Meteo adapter wiring with persistent IndexedDB snapshot cache
 * and fail-visible offline / HTTP 429 rate-limit fallback (AC-22, NFR-11, FR-FCT-01).
 */
import {
  MemoryWeatherCache,
  createDailyStepGridForScenario,
  createOpenMeteoWeatherSource,
  type Scenario,
  type WeatherCache,
  type WeatherFallbackEvent,
  type WeatherFrame,
  type WeatherQuery,
  type WeatherReadResult,
} from '@dar-chams/engine';

const DEFAULT_DB_NAME = 'dar-chams-weather-cache';
const DEFAULT_STORE_NAME = 'snapshots';
const DB_VERSION = 1;

export interface IndexedDbWeatherCacheOptions {
  readonly dbName?: string;
  readonly storeName?: string;
  readonly idbFactory?: IDBFactory | null;
}

/**
 * Persistent browser `WeatherCache` backed by IndexedDB, degrading transparently to an
 * in-memory cache when `indexedDB` is unavailable (SSR, private mode, or restricted sandboxes).
 */
export class IndexedDbWeatherCache implements WeatherCache {
  readonly #dbName: string;
  readonly #storeName: string;
  readonly #idbFactory: IDBFactory | null;
  readonly #memoryFallback = new MemoryWeatherCache();
  #usingMemoryFallback = false;

  constructor(options: IndexedDbWeatherCacheOptions = {}) {
    this.#dbName = options.dbName ?? DEFAULT_DB_NAME;
    this.#storeName = options.storeName ?? DEFAULT_STORE_NAME;
    if (options.idbFactory !== undefined) {
      this.#idbFactory = options.idbFactory;
    } else {
      this.#idbFactory = typeof globalThis.indexedDB !== 'undefined' ? globalThis.indexedDB : null;
    }
    if (!this.#idbFactory) {
      this.#usingMemoryFallback = true;
    }
  }

  get storageMode(): 'indexeddb' | 'memory-fallback' {
    return this.#usingMemoryFallback ? 'memory-fallback' : 'indexeddb';
  }

  async read(key: string): Promise<unknown | null> {
    if (!this.#idbFactory || this.#usingMemoryFallback) {
      return this.#memoryFallback.read(key);
    }
    try {
      const db = await this.#openDatabase();
      return await new Promise<unknown | null>((resolve, reject) => {
        const tx = db.transaction(this.#storeName, 'readonly');
        const store = tx.objectStore(this.#storeName);
        const req = store.get(key);
        req.onsuccess = () => {
          db.close();
          const record = req.result as { key?: string; value?: unknown } | undefined;
          resolve(record && 'value' in record ? record.value : (req.result ?? null));
        };
        req.onerror = () => {
          db.close();
          reject(req.error ?? new Error('IndexedDB read failed'));
        };
      });
    } catch {
      this.#usingMemoryFallback = true;
      return this.#memoryFallback.read(key);
    }
  }

  async write(key: string, value: unknown): Promise<void> {
    // Always keep memory mirror warm in case a later IndexedDB call is blocked.
    await this.#memoryFallback.write(key, value);
    if (!this.#idbFactory || this.#usingMemoryFallback) {
      return;
    }
    try {
      const db = await this.#openDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(this.#storeName, 'readwrite');
        const store = tx.objectStore(this.#storeName);
        const req = store.put({ key, value, updatedAt: Date.now() });
        req.onsuccess = () => {
          db.close();
          resolve();
        };
        req.onerror = () => {
          db.close();
          reject(req.error ?? new Error('IndexedDB write failed'));
        };
      });
    } catch {
      this.#usingMemoryFallback = true;
    }
  }

  #openDatabase(): Promise<IDBDatabase> {
    const factory = this.#idbFactory;
    if (!factory) {
      return Promise.reject(new Error('IndexedDB is unavailable'));
    }
    return new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(this.#dbName, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(this.#storeName)) {
          db.createObjectStore(this.#storeName, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'));
    });
  }
}

export interface BrowserWeatherFetchInput {
  readonly scenario: Scenario;
  readonly query?: WeatherQuery;
  readonly cache?: WeatherCache;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly horizonHours?: number;
  readonly alignStartToUtcNow?: boolean;
  readonly now?: Date;
}

export interface BrowserWeatherLoadResult {
  readonly query: WeatherQuery;
  readonly frames: readonly WeatherFrame[];
  readonly source: WeatherReadResult['source'];
  readonly provenanceClass: 'X' | 'S';
  readonly provenanceLabel: string;
  readonly cacheBackend: 'indexeddb' | 'memory-fallback' | 'custom';
  readonly fallbackEvent: WeatherFallbackEvent | null;
  readonly rateLimited: boolean;
  readonly warning: string | null;
}

function alignScenarioStartToUtcHour(scenario: Scenario, now: Date): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  const minuteZeroIso = `${year}-${month}-${day}T00:00:00Z`;
  void scenario.site.timezone;
  return minuteZeroIso;
}

/**
 * Builds a validated `WeatherQuery` from a scenario, optionally aligning the start
 * timestamp to today's UTC midnight so live Open-Meteo forecast requests stay in-window.
 */
export function buildBrowserWeatherQuery(
  scenario: Scenario,
  options: {
    readonly horizonHours?: number;
    readonly alignStartToUtcNow?: boolean;
    readonly now?: Date;
  } = {},
): WeatherQuery {
  const horizonHours = options.horizonHours ?? Math.min(48, scenario.simulation.horizon_hours);
  const startIso = options.alignStartToUtcNow
    ? alignScenarioStartToUtcHour(scenario, options.now ?? new Date())
    : scenario.simulation.start;
  const grid = createDailyStepGridForScenario(
    startIso,
    scenario.simulation.timestep_minutes,
    horizonHours,
  );
  return {
    site: scenario.site,
    grid,
    weather: scenario.weather,
    seed: scenario.simulation.seed,
  };
}

/**
 * Loads weather frames through Open-Meteo with IndexedDB snapshot persistence and
 * explicit fallback provenance (`X` external live/cached vs `S` synthetic fallback).
 */
export async function loadBrowserOpenMeteoWeather(
  input: BrowserWeatherFetchInput,
): Promise<BrowserWeatherLoadResult> {
  const query =
    input.query ??
    buildBrowserWeatherQuery(input.scenario, {
      horizonHours: input.horizonHours,
      alignStartToUtcNow: input.alignStartToUtcNow,
      now: input.now,
    });
  const cache = input.cache ?? new IndexedDbWeatherCache();
  const source = createOpenMeteoWeatherSource({
    fetch: input.fetch,
    cache,
    timeoutMs: input.timeoutMs ?? 8_000,
  });
  const readResult = await source.read(query);
  const fallbackReason = readResult.fallbackEvent?.reason ?? '';
  const rateLimited = /\bHTTP 429\b|rate limit/i.test(fallbackReason);
  const provenanceClass: 'X' | 'S' = readResult.source === 'synthetic' ? 'S' : 'X';
  const provenanceLabel =
    readResult.source === 'provider'
      ? 'X · External (Open-Meteo live forecast)'
      : readResult.source === 'cached'
        ? 'X · Cached (Open-Meteo IndexedDB snapshot)'
        : 'S · Synthetic (deterministic offline weather fallback)';

  const cacheBackend = cache instanceof IndexedDbWeatherCache ? cache.storageMode : 'custom';

  const warning =
    rateLimited && readResult.warning === null
      ? `Open-Meteo rate limit (${fallbackReason}); using ${readResult.source} fallback.`
      : readResult.warning;

  return {
    query,
    frames: readResult.frames,
    source: readResult.source,
    provenanceClass,
    provenanceLabel,
    cacheBackend,
    fallbackEvent: readResult.fallbackEvent,
    rateLimited,
    warning,
  };
}
