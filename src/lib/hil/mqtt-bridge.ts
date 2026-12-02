'use client';

/**
 * Browser MQTT-over-WSS bridge for Phase 04A Wokwi HIL (04A.3).
 * Consumes strict schema-validated telemetry and sends bounded <= 5V commands.
 */
import mqtt, { type MqttClient } from 'mqtt';
import {
  parseWokwiTelemetryPayload,
  type WokwiDownlinkCommand,
  type WokwiTelemetryFrame,
} from '@dar-chams/engine';

export interface WokwiConnectionConfig {
  readonly brokerUrl: string;
  readonly topicPrefix: string;
  readonly siteId: string;
  readonly deviceId: string;
}

export const DEFAULT_WOKWI_CONFIG: WokwiConnectionConfig = {
  brokerUrl: process.env.NEXT_PUBLIC_WOKWI_MQTT_BROKER ?? 'wss://broker.hivemq.com:8884/mqtt',
  topicPrefix: process.env.NEXT_PUBLIC_WOKWI_TOPIC_PREFIX ?? '',
  siteId: process.env.NEXT_PUBLIC_WOKWI_SITE_ID ?? 'tunis-tracking-v1',
  deviceId: process.env.NEXT_PUBLIC_WOKWI_DEVICE_ID ?? 'esp32-wokwi-01',
};

export interface WokwiBridgeHandlers {
  readonly onStatus: (
    status: 'disconnected' | 'connecting' | 'connected' | 'error',
    detail: string,
  ) => void;
  readonly onTelemetry: (frame: WokwiTelemetryFrame) => void;
}

const FORBIDDEN_MQTT_CHARS = /[/+#\s]/;

export function isValidTopicSegment(segment: string): boolean {
  const trimmed = segment.trim();
  return trimmed.length > 0 && !FORBIDDEN_MQTT_CHARS.test(trimmed);
}

export function isValidTopicPrefix(prefix: string): boolean {
  const trimmed = prefix.trim();
  return (
    trimmed.length >= 8 &&
    trimmed !== 'replace-with-long-random-prefix' &&
    !FORBIDDEN_MQTT_CHARS.test(trimmed)
  );
}

export function isValidBrokerWssUrl(brokerUrl: string): boolean {
  const trimmed = brokerUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'wss:' || parsed.protocol === 'ws:') && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function validateWokwiConnectionConfig(
  config: WokwiConnectionConfig,
):
  | { readonly ok: true; readonly config: WokwiConnectionConfig }
  | { readonly ok: false; readonly reason: string } {
  if (!isValidBrokerWssUrl(config.brokerUrl)) {
    return {
      ok: false,
      reason: 'Broker URL must be a valid ws:// or wss:// WebSocket MQTT endpoint.',
    };
  }
  if (!isValidTopicPrefix(config.topicPrefix)) {
    return {
      ok: false,
      reason:
        'Configure a random topic prefix (>= 8 chars, no spaces or /, +, #) in .env.local or the session field before connecting.',
    };
  }
  if (!isValidTopicSegment(config.siteId)) {
    return {
      ok: false,
      reason: 'Site ID must be non-empty and match DAR_CHAMS_SITE_ID without spaces or /, +, #.',
    };
  }
  if (!isValidTopicSegment(config.deviceId)) {
    return {
      ok: false,
      reason:
        'Device ID must be non-empty and match DAR_CHAMS_DEVICE_ID without spaces or /, +, #.',
    };
  }
  return {
    ok: true,
    config: {
      brokerUrl: config.brokerUrl.trim(),
      topicPrefix: config.topicPrefix.trim(),
      siteId: config.siteId.trim(),
      deviceId: config.deviceId.trim(),
    },
  };
}

export function buildTopicPaths(config: WokwiConnectionConfig) {
  const base = `dar-chams/${config.topicPrefix.trim()}/${config.siteId.trim()}/${config.deviceId.trim()}`;
  return {
    uplink: `${base}/uplink`,
    downlink: `${base}/downlink`,
  };
}

export function buildRedactedTopicPaths(
  config: Pick<WokwiConnectionConfig, 'siteId' | 'deviceId'>,
) {
  const site = config.siteId.trim() || '<site-id>';
  const device = config.deviceId.trim() || '<device-id>';
  const base = `dar-chams/<redacted-prefix>/${site}/${device}`;
  return {
    uplink: `${base}/uplink`,
    downlink: `${base}/downlink`,
  };
}

export function redactSecretInText(text: string, prefix: string): string {
  const trimmed = prefix.trim();
  if (!trimmed) return text;
  return text.split(trimmed).join('<redacted-prefix>');
}

export function processWokwiUplinkPayload(
  payloadText: string,
  handlers: Pick<WokwiBridgeHandlers, 'onStatus' | 'onTelemetry'>,
  secretPrefix = '',
): WokwiTelemetryFrame | null {
  try {
    const parsed = JSON.parse(payloadText) as unknown;
    const frame = parseWokwiTelemetryPayload(parsed);
    handlers.onTelemetry(frame);
    return frame;
  } catch (error) {
    const detail = redactSecretInText(
      error instanceof Error ? error.message : String(error),
      secretPrefix,
    );
    handlers.onStatus('error', `Ignored malformed Wokwi telemetry packet: ${detail}`);
    return null;
  }
}

export interface WokwiBridgeHandle {
  publishDownlink(command: WokwiDownlinkCommand): void;
  disconnect(): void;
}

export function connectWokwiBridge(
  config: WokwiConnectionConfig,
  handlers: WokwiBridgeHandlers,
): WokwiBridgeHandle {
  const checked = validateWokwiConnectionConfig(config);
  if (!checked.ok) {
    handlers.onStatus('error', checked.reason);
    return {
      publishDownlink: () => undefined,
      disconnect: () => undefined,
    };
  }

  const normalized = checked.config;
  const topics = buildTopicPaths(normalized);
  const redactedTopics = buildRedactedTopicPaths(normalized);
  handlers.onStatus(
    'connecting',
    `Connecting to ${normalized.brokerUrl} (${redactedTopics.uplink})…`,
  );

  const client: MqttClient = mqtt.connect(normalized.brokerUrl, {
    reconnectPeriod: 4000,
    connectTimeout: 8000,
    clean: true,
  });

  let closedManually = false;

  client.on('connect', () => {
    client.subscribe(topics.uplink, (err) => {
      if (err) {
        handlers.onStatus(
          'error',
          `MQTT WSS subscribe failed on ${redactedTopics.uplink}: ${redactSecretInText(err.message, normalized.topicPrefix)}`,
        );
        return;
      }
      handlers.onStatus('connected', `Subscribed to ${redactedTopics.uplink}`);
    });
  });

  client.on('message', (topic, payload) => {
    if (topic !== topics.uplink) return;
    processWokwiUplinkPayload(payload.toString(), handlers, normalized.topicPrefix);
  });

  client.on('offline', () => {
    if (!closedManually) {
      handlers.onStatus('error', 'MQTT WSS broker offline or network unreachable.');
    }
  });

  client.on('error', (error) => {
    handlers.onStatus(
      'error',
      `MQTT WSS error: ${redactSecretInText(error.message, normalized.topicPrefix)}`,
    );
  });

  client.on('close', () => {
    handlers.onStatus(
      'disconnected',
      closedManually ? 'Disconnected from Wokwi MQTT-over-WSS.' : 'MQTT WSS connection closed.',
    );
  });

  return {
    publishDownlink(command) {
      if (!client.connected) return;
      client.publish(topics.downlink, JSON.stringify(command));
    },
    disconnect() {
      closedManually = true;
      client.end(true);
    },
  };
}
