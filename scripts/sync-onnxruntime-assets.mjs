#!/usr/bin/env node
/**
 * Copies pinned onnxruntime-web WASM/MJS assets into gitignored public/onnxruntime/
 * so Next.js static export serves browser ONNX inference offline without any CDN (NFR-02).
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const SRC_DIR = path.join(ROOT, 'node_modules', 'onnxruntime-web', 'dist');
const DEST_DIR = path.join(ROOT, 'public', 'onnxruntime');

const ASSETS = [
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
];

fs.mkdirSync(DEST_DIR, { recursive: true });
for (const file of ASSETS) {
  const from = path.join(SRC_DIR, file);
  const to = path.join(DEST_DIR, file);
  if (fs.existsSync(from)) {
    fs.copyFileSync(from, to);
  }
}
console.log(`Synced ${ASSETS.length} onnxruntime-web assets to public/onnxruntime/.`);
