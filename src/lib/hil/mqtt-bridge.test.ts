import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildRedactedTopicPaths,
  buildTopicPaths,
  connectWokwiBridge,
  DEFAULT_WOKWI_CONFIG,
  isValidTopicPrefix,
  processWokwiUplinkPayload,
  redactSecretInText,
  validateWokwiConnectionConfig,
} from './mqtt-bridge.ts';
import { parseReplayFixtureMetadata } from './replay-provenance.ts';

describe('Wokwi MQTT WSS bridge helpers (04A.3)', () => {
  it('defaults siteId to match Overview initial tunis-tracking-v1 preset unless env overrides it', () => {
    expect(DEFAULT_WOKWI_CONFIG.siteId).toBe(
      process.env.NEXT_PUBLIC_WOKWI_SITE_ID ?? 'tunis-tracking-v1',
    );
  });

  it('rejects invalid prefixes, wildcards, bad broker URLs, and missing IDs', () => {
    expect(isValidTopicPrefix('')).toBe(false);
    expect(isValidTopicPrefix('short')).toBe(false);
    expect(isValidTopicPrefix('replace-with-long-random-prefix')).toBe(false);
    expect(isValidTopicPrefix('bad/prefix+with#chars')).toBe(false);
    expect(isValidTopicPrefix('f8a2b9c4d1e67390')).toBe(true);

    expect(
      validateWokwiConnectionConfig({
        ...DEFAULT_WOKWI_CONFIG,
        brokerUrl: 'http://not-websocket',
        topicPrefix: 'f8a2b9c4d1e67390',
      }).ok,
    ).toBe(false);

    expect(
      validateWokwiConnectionConfig({
        ...DEFAULT_WOKWI_CONFIG,
        topicPrefix: 'f8a2b9c4d1e67390',
        siteId: 'bad+site',
      }).ok,
    ).toBe(false);

    expect(
      validateWokwiConnectionConfig({
        ...DEFAULT_WOKWI_CONFIG,
        topicPrefix: 'f8a2b9c4d1e67390',
        deviceId: '',
      }).ok,
    ).toBe(false);

    const valid = validateWokwiConnectionConfig({
      brokerUrl: 'wss://broker.hivemq.com:8884/mqtt',
      topicPrefix: '  f8a2b9c4d1e67390  ',
      siteId: ' tunis-tracking-v1 ',
      deviceId: ' esp32-wokwi-01 ',
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.config.topicPrefix).toBe('f8a2b9c4d1e67390');
      expect(valid.config.siteId).toBe('tunis-tracking-v1');
      expect(valid.config.deviceId).toBe('esp32-wokwi-01');
    }
  });

  it('builds deterministic topic paths and redacts secret prefix from UI/log text', () => {
    const secret = 'rnd_secret_987654321';
    const paths = buildTopicPaths({
      ...DEFAULT_WOKWI_CONFIG,
      topicPrefix: secret,
      siteId: 'tunis-tracking-v1',
      deviceId: 'esp32-wokwi-01',
    });
    expect(paths.uplink).toBe(`dar-chams/${secret}/tunis-tracking-v1/esp32-wokwi-01/uplink`);
    expect(paths.downlink).toBe(`dar-chams/${secret}/tunis-tracking-v1/esp32-wokwi-01/downlink`);

    const redacted = buildRedactedTopicPaths({
      siteId: 'tunis-tracking-v1',
      deviceId: 'esp32-wokwi-01',
    });
    expect(redacted.uplink).toBe(
      'dar-chams/<redacted-prefix>/tunis-tracking-v1/esp32-wokwi-01/uplink',
    );
    expect(redactSecretInText(`failed on ${paths.uplink}`, secret)).not.toContain(secret);

    const events: Array<{ status: string; detail: string }> = [];
    const handle = connectWokwiBridge(
      { ...DEFAULT_WOKWI_CONFIG, topicPrefix: 'replace-with-long-random-prefix' },
      {
        onStatus: (status, detail) => events.push({ status, detail }),
        onTelemetry: () => undefined,
      },
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.status).toBe('error');
    expect(events[0]?.detail).not.toContain('replace-with-long-random-prefix');
    handle.disconnect();
  });

  it('rejects malformed telemetry packets with error status and zero emitted frames', () => {
    const statuses: Array<{ status: string; detail: string }> = [];
    const frames: unknown[] = [];

    const badJson = processWokwiUplinkPayload(
      '{not-json',
      {
        onStatus: (status, detail) => statuses.push({ status, detail }),
        onTelemetry: (frame) => frames.push(frame),
      },
      'rnd_secret_987654321',
    );
    expect(badJson).toBeNull();

    const wrongSchema = processWokwiUplinkPayload(
      JSON.stringify({ schema_version: '0.1.0', measurements: [] }),
      {
        onStatus: (status, detail) => statuses.push({ status, detail }),
        onTelemetry: (frame) => frames.push(frame),
      },
    );
    expect(wrongSchema).toBeNull();
    expect(frames).toHaveLength(0);
    expect(statuses.map((s) => s.status)).toEqual(['error', 'error']);
  });
});

describe('Offline replay provenance metadata (04A.4)', () => {
  it('loads committed fixture metadata consistently against fixtures/wokwi-04a-60s.jsonl', () => {
    const rawMeta = fs.readFileSync(
      path.join(process.cwd(), 'fixtures/wokwi-04a-60s.meta.json'),
      'utf8',
    );
    const rawLines = fs
      .readFileSync(path.join(process.cwd(), 'fixtures/wokwi-04a-60s.jsonl'), 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { uptime_s: number; source_mode: string });

    const meta = parseReplayFixtureMetadata(rawMeta);
    expect(meta.fixture).toBe('fixtures/wokwi-04a-60s.jsonl');
    expect(meta.captureKind).toBe('wokwi-capture');
    expect(meta.genuineCaptureVerified).toBe(true);
    expect(typeof meta.recordedAtUtc).toBe('string');
    expect(meta.sampleCount).toBe(rawLines.length);
    expect(meta.uptimeRangeSeconds).toEqual([
      rawLines[0]!.uptime_s,
      rawLines[rawLines.length - 1]!.uptime_s,
    ]);
  });

  it('rejects inconsistent provenance claims', () => {
    expect(() =>
      parseReplayFixtureMetadata(
        JSON.stringify({
          captureKind: 'synthetic-placeholder',
          genuineCaptureVerified: true,
          sampleCount: 30,
          uptimeRangeSeconds: [0, 58],
        }),
      ),
    ).toThrow(/cannot claim genuineCaptureVerified/i);

    expect(() =>
      parseReplayFixtureMetadata(
        JSON.stringify({
          captureKind: 'wokwi-capture',
          genuineCaptureVerified: true,
          sampleCount: 30,
          uptimeRangeSeconds: [0, 58],
          recordedAtUtc: null,
        }),
      ),
    ).toThrow(/recordedAtUtc/i);
  });
});

describe('Wokwi diagram.json wiring (04A.3)', () => {
  it('connects all board-esp32-devkit-v1 signals using valid esp:D* and GND.1/GND.2 pins', () => {
    const diagram = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'embedded/diagram.json'), 'utf8'),
    ) as { connections: Array<[string, string, string, string[]]> };

    const flatEndpoints = diagram.connections.flatMap(([from, to]) => [from, to]);
    expect(flatEndpoints).toContain('esp:D4');
    expect(flatEndpoints).toContain('esp:D34');
    expect(flatEndpoints).toContain('esp:D18');
    expect(flatEndpoints).toContain('esp:D25');
    expect(flatEndpoints).toContain('esp:D26');
    expect(flatEndpoints).toContain('esp:D27');
    expect(flatEndpoints).not.toContain('esp:GND.3');
    for (const bareGpio of ['esp:4', 'esp:18', 'esp:25', 'esp:26', 'esp:27', 'esp:34']) {
      expect(flatEndpoints).not.toContain(bareGpio);
    }
  });
});
