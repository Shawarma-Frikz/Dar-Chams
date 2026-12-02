/**
 * Captures a genuine 60-second Phase 04A.4 Wokwi HIL telemetry session over
 * MQTT-over-WSS, validates every packet through the engine schema parser, and
 * writes fixtures/wokwi-04a-60s.jsonl + fixtures/wokwi-04a-60s.meta.json.
 *
 * Reads credentials from process.env or .env.local and NEVER prints or stores
 * NEXT_PUBLIC_WOKWI_TOPIC_PREFIX.
 */
import fs from 'node:fs';
import path from 'node:path';
import mqtt from 'mqtt';
import { parseWokwiTelemetryPayload } from '../packages/engine/src/index.ts';

function loadDotEnvLocal(rootDir) {
  const envPath = path.join(rootDir, '.env.local');
  if (!fs.existsSync(envPath)) return {};
  const out = {};
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    out[key] = val;
  }
  return out;
}

function parseArgs(argv) {
  let durationSec = 60;
  let outFile = 'fixtures/wokwi-04a-60s.jsonl';
  let siteOverride = null;
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--duration' && argv[i + 1]) {
      durationSec = Number(argv[i + 1]);
      i += 1;
    } else if (arg === '--out' && argv[i + 1]) {
      outFile = argv[i + 1];
      i += 1;
    } else if (arg === '--site' && argv[i + 1]) {
      siteOverride = argv[i + 1];
      i += 1;
    }
  }
  return { durationSec, outFile, siteOverride, help };
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(
    'Usage: node scripts/capture-wokwi-fixture.mjs [--duration 60] [--site tunis-tracking-v1] [--out fixtures/wokwi-04a-60s.jsonl]',
  );
  console.log(
    'Reads NEXT_PUBLIC_WOKWI_MQTT_BROKER, _TOPIC_PREFIX, _SITE_ID, _DEVICE_ID from env or .env.local.',
  );
  process.exit(0);
}

const rootDir = process.cwd();
const fileEnv = loadDotEnvLocal(rootDir);
const brokerUrl =
  process.env.NEXT_PUBLIC_WOKWI_MQTT_BROKER ??
  fileEnv.NEXT_PUBLIC_WOKWI_MQTT_BROKER ??
  'wss://broker.hivemq.com:8884/mqtt';
const topicPrefix = (
  process.env.NEXT_PUBLIC_WOKWI_TOPIC_PREFIX ??
  fileEnv.NEXT_PUBLIC_WOKWI_TOPIC_PREFIX ??
  ''
).trim();
const siteId = (
  args.siteOverride ??
  process.env.NEXT_PUBLIC_WOKWI_SITE_ID ??
  fileEnv.NEXT_PUBLIC_WOKWI_SITE_ID ??
  'tunis-tracking-v1'
).trim();
const deviceId = (
  process.env.NEXT_PUBLIC_WOKWI_DEVICE_ID ??
  fileEnv.NEXT_PUBLIC_WOKWI_DEVICE_ID ??
  'esp32-wokwi-01'
).trim();

if (!topicPrefix || topicPrefix.length < 8 || topicPrefix === 'replace-with-long-random-prefix') {
  console.error(
    'FAILED: Set a real NEXT_PUBLIC_WOKWI_TOPIC_PREFIX (>= 8 chars) in .env.local or the environment.',
  );
  process.exit(1);
}

if (!Number.isFinite(args.durationSec) || args.durationSec < 6 || args.durationSec > 600) {
  console.error('FAILED: --duration must be between 6 and 600 seconds.');
  process.exit(1);
}

const uplinkTopic = `dar-chams/${topicPrefix}/${siteId}/${deviceId}/uplink`;
const redactedTopic = `dar-chams/<redacted-prefix>/${siteId}/${deviceId}/uplink`;
const recordedLines = [];
const recordedFrames = [];

console.log(`Connecting to ${brokerUrl} for ${args.durationSec}s on ${redactedTopic}...`);
const client = mqtt.connect(brokerUrl, { connectTimeout: 10000, clean: true });

let finishTimer = null;

function finalizeCapture() {
  if (finishTimer) clearTimeout(finishTimer);
  client.end(true);
  if (recordedLines.length === 0) {
    console.error(
      `FAILED: Received 0 valid Wokwi packets on ${redactedTopic} within ${args.durationSec}s.`,
    );
    console.error(
      'Check Wokwi Serial Monitor: rebuild firmware (pio run -d embedded), restart Wokwi, and confirm DAR_CHAMS_SITE_ID / DAR_CHAMS_TOPIC_PREFIX in embedded/include/secrets.h match .env.local.',
    );
    process.exit(1);
  }
  const absOut = path.join(rootDir, args.outFile);
  const absMeta = absOut.replace(/\.jsonl$/, '.meta.json');
  fs.writeFileSync(absOut, `${recordedLines.join('\n')}\n`, 'utf8');
  const firstUptime = recordedFrames[0].uptimeS;
  const lastUptime = recordedFrames[recordedFrames.length - 1].uptimeS;
  const simSpanS = lastUptime - firstUptime;
  const lines = [
    '{',
    `  "fixture": ${JSON.stringify(args.outFile.replace(/\\/g, '/'))},`,
    `  "schema_version": ${JSON.stringify(recordedFrames[0].schemaVersion)},`,
    '  "captureKind": "wokwi-capture",',
    '  "genuineCaptureVerified": true,',
    `  "sampleCount": ${recordedFrames.length},`,
    '  "intervalSeconds": 2,',
    `  "uptimeRangeSeconds": [${firstUptime}, ${lastUptime}],`,
    `  "siteId": ${JSON.stringify(siteId)},`,
    `  "deviceId": ${JSON.stringify(deviceId)},`,
    `  "recordedAtUtc": ${JSON.stringify(new Date().toISOString())},`,
    `  "broker": ${JSON.stringify(brokerUrl)},`,
    '  "notes": "Genuine live Wokwi ESP32 MQTT-over-WSS capture recorded via capture-wokwi-fixture.mjs."',
    '}',
  ];
  fs.writeFileSync(absMeta, `${lines.join('\n')}\n`, 'utf8');
  console.log(
    `PASS: Captured ${recordedFrames.length} validated frames (${firstUptime}..${lastUptime}s, sim span ${simSpanS}s) to ${args.outFile} + ${path.relative(rootDir, absMeta).replace(/\\/g, '/')}.`,
  );
  if (simSpanS < 58) {
    console.warn(
      `WARN: Simulated ESP32 uptime span is ${simSpanS}s (< 58s) because Wokwi ran slower than 1x real-time; re-run with a longer --duration (e.g. --duration 200) for a full 60s ESP32 session.`,
    );
  }
  process.exit(0);
}

client.on('connect', () => {
  console.log(`Connected. Recording live Wokwi packets for ${args.durationSec}s...`);
  client.subscribe(uplinkTopic, (err) => {
    if (err) {
      console.error(`FAILED: Subscribe error: ${err.message}`);
      client.end(true);
      process.exit(1);
    }
    finishTimer = setTimeout(finalizeCapture, args.durationSec * 1000);
  });
});

client.on('message', (topic, payload) => {
  if (topic !== uplinkTopic) return;
  try {
    const rawObj = JSON.parse(payload.toString());
    const validated = parseWokwiTelemetryPayload(rawObj);
    recordedLines.push(JSON.stringify(rawObj));
    recordedFrames.push(validated);
    console.log(
      `  [${recordedFrames.length}] seq=${validated.sequence} uptime=${validated.uptimeS}s temp=${validated.ambientTempC}°C ldr=${validated.lightProxyUnitless} tilt=${validated.actuators.servoTiltDeg}°`,
    );
  } catch (error) {
    console.warn(
      `Skipped invalid packet: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
});

client.on('error', (error) => {
  console.error(`FAILED: MQTT error: ${error.message}`);
  if (finishTimer) clearTimeout(finishTimer);
  client.end(true);
  process.exit(1);
});
