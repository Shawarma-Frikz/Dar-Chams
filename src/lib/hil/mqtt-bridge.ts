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
  siteId: process.env.NEXT_PUBLIC_WOKWI_SITE_ID ?? 'tunis-typical-v1',
  deviceId: process.env.NEXT_PUBLIC_WOKWI_DEVICE_ID ?? 'esp32-wokwi-01',
};

export interface WokwiBridgeHandlers {
  readonly onStatus: (
    status: 'disconnected' | 'connecting' | 'connected' | 'error',
    detail: string,
  ) => void;
  readonly onTelemetry: (frame: WokwiTelemetryFrame) => void;
}

export function isValidTopicPrefix(prefix: string): boolean {
  const trimmed = prefix.trim();
  return trimmed.length >= 8 && trimmed !== 'replace-with-long-random-prefix';
}

export function buildTopicPaths(config: WokwiConnectionConfig) {
  const base = `dar-chams/${config.topicPrefix.trim()}/${config.siteId.trim()}/${config.deviceId.trim()}`;
  return {
    uplink: `${base}/uplink`,
    downlink: `${base}/downlink`,
  };
}

export interface WokwiBridgeHandle {
  publishDownlink(command: WokwiDownlinkCommand): void;
  disconnect(): void;
}

export function connectWokwiBridge(
  config: WokwiConnectionConfig,
  handlers: WokwiBridgeHandlers,
): WokwiBridgeHandle {
  if (!isValidTopicPrefix(config.topicPrefix)) {
    handlers.onStatus(
      'error',
      'Configure a long random topic prefix (in .env.local or the session field) before connecting live Wokwi MQTT.',
    );
    return {
      publishDownlink: () => undefined,
      disconnect: () => undefined,
    };
  }

  const topics = buildTopicPaths(config);
  handlers.onStatus('connecting', `Connecting to ${config.brokerUrl} (${topics.uplink})…`);

  const client: MqttClient = mqtt.connect(config.brokerUrl, {
    reconnectPeriod: 4000,
    connectTimeout: 8000,
    clean: true,
  });

  client.on('connect', () => {
    handlers.onStatus('connected', `Subscribed to ${topics.uplink}`);
    client.subscribe(topics.uplink);
  });

  client.on('message', (topic, payload) => {
    if (topic !== topics.uplink) return;
    try {
      const parsed = JSON.parse(payload.toString()) as unknown;
      const frame = parseWokwiTelemetryPayload(parsed);
      handlers.onTelemetry(frame);
    } catch (error) {
      handlers.onStatus(
        'error',
        `Ignored malformed telemetry packet: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  });

  client.on('error', (error) => {
    handlers.onStatus('error', `MQTT WSS error: ${error.message}`);
  });

  client.on('close', () => {
    handlers.onStatus('disconnected', 'MQTT WSS connection closed.');
  });

  return {
    publishDownlink(command) {
      if (!client.connected) return;
      client.publish(topics.downlink, JSON.stringify(command));
    },
    disconnect() {
      client.end(true);
    },
  };
}
