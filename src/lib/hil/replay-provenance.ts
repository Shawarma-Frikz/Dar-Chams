/**
 * Provenance metadata parser for Phase 04A.4 offline replay fixtures.
 * Distinguishes synthetic placeholder baselines from genuine Wokwi captures.
 */

export type ReplayCaptureKind = 'wokwi-capture' | 'synthetic-placeholder';

export interface ReplayFixtureMetadata {
  readonly fixture: string;
  readonly schemaVersion: string;
  readonly captureKind: ReplayCaptureKind;
  readonly genuineCaptureVerified: boolean;
  readonly sampleCount: number;
  readonly intervalSeconds: number;
  readonly uptimeRangeSeconds: readonly [number, number];
  readonly siteId: string;
  readonly deviceId: string;
  readonly recordedAtUtc: string | null;
  readonly broker: string | null;
  readonly notes: string;
}

export function parseReplayFixtureMetadata(rawJson: string): ReplayFixtureMetadata {
  const parsed = JSON.parse(rawJson) as Record<string, unknown>;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Replay provenance metadata must be a JSON object.');
  }

  const captureKind = parsed.captureKind;
  if (captureKind !== 'wokwi-capture' && captureKind !== 'synthetic-placeholder') {
    throw new Error(`Invalid captureKind "${String(captureKind)}".`);
  }

  const genuineCaptureVerified = parsed.genuineCaptureVerified;
  if (typeof genuineCaptureVerified !== 'boolean') {
    throw new Error('genuineCaptureVerified must be a boolean.');
  }
  if (captureKind === 'synthetic-placeholder' && genuineCaptureVerified) {
    throw new Error('Synthetic placeholder fixture cannot claim genuineCaptureVerified=true.');
  }
  if (
    captureKind === 'wokwi-capture' &&
    genuineCaptureVerified &&
    typeof parsed.recordedAtUtc !== 'string'
  ) {
    throw new Error('Verified Wokwi capture metadata must record recordedAtUtc.');
  }

  const range = parsed.uptimeRangeSeconds;
  if (
    !Array.isArray(range) ||
    range.length !== 2 ||
    typeof range[0] !== 'number' ||
    typeof range[1] !== 'number'
  ) {
    throw new Error('uptimeRangeSeconds must be a [start, end] numeric tuple.');
  }

  if (typeof parsed.sampleCount !== 'number' || parsed.sampleCount <= 0) {
    throw new Error('sampleCount must be a positive number.');
  }

  return {
    fixture: String(parsed.fixture ?? 'fixtures/wokwi-04a-60s.jsonl'),
    schemaVersion: String(parsed.schema_version ?? '0.1.0'),
    captureKind,
    genuineCaptureVerified,
    sampleCount: parsed.sampleCount,
    intervalSeconds: typeof parsed.intervalSeconds === 'number' ? parsed.intervalSeconds : 2,
    uptimeRangeSeconds: [range[0], range[1]],
    siteId: String(parsed.siteId ?? 'tunis-tracking-v1'),
    deviceId: String(parsed.deviceId ?? 'esp32-wokwi-01'),
    recordedAtUtc: typeof parsed.recordedAtUtc === 'string' ? parsed.recordedAtUtc : null,
    broker: typeof parsed.broker === 'string' ? parsed.broker : null,
    notes: String(parsed.notes ?? ''),
  };
}
