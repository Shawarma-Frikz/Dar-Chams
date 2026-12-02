import { describe, expect, it } from 'vitest';
import {
  buildTopicPaths,
  connectWokwiBridge,
  DEFAULT_WOKWI_CONFIG,
  isValidTopicPrefix,
} from './mqtt-bridge.ts';

describe('Wokwi MQTT WSS bridge helpers (04A.3)', () => {
  it('rejects missing or placeholder topic prefixes and never leaks a secret prefix', () => {
    expect(isValidTopicPrefix('')).toBe(false);
    expect(isValidTopicPrefix('short')).toBe(false);
    expect(isValidTopicPrefix('replace-with-long-random-prefix')).toBe(false);
    expect(isValidTopicPrefix('f8a2b9c4d1e67390')).toBe(true);

    const statuses: string[] = [];
    const handle = connectWokwiBridge(
      { ...DEFAULT_WOKWI_CONFIG, topicPrefix: 'replace-with-long-random-prefix' },
      {
        onStatus: (status) => statuses.push(status),
        onTelemetry: () => undefined,
      },
    );
    expect(statuses).toEqual(['error']);
    handle.disconnect();
  });

  it('builds deterministic site and device MQTT uplink/downlink paths', () => {
    const paths = buildTopicPaths({
      ...DEFAULT_WOKWI_CONFIG,
      topicPrefix: 'rnd_abc12345',
      siteId: 'tunis-tracking-v1',
      deviceId: 'esp32-wokwi-01',
    });
    expect(paths.uplink).toBe('dar-chams/rnd_abc12345/tunis-tracking-v1/esp32-wokwi-01/uplink');
    expect(paths.downlink).toBe('dar-chams/rnd_abc12345/tunis-tracking-v1/esp32-wokwi-01/downlink');
  });
});
