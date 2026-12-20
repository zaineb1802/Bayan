// Copies the transformers.js (v3) browser bundle and the ONNX Runtime WASM/WebGPU binaries into
// bayan/vendor/transformers/. MV3 forbids remotely hosted code, so these must ship inside the
// extension (model weights are data and are downloaded/cached at runtime).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, 'node_modules', '@huggingface', 'transformers', 'dist');
const outDir = path.join(root, 'bayan', 'vendor', 'transformers');
const files = ['transformers.min.js', 'ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'];

if (!fs.existsSync(dist)) {
  console.error('Run `npm install` first.');
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });
for (const file of files) {
  fs.copyFileSync(path.join(dist, file), path.join(outDir, file));
  console.log(`copied ${file} (${(fs.statSync(path.join(outDir, file)).size / 1e6).toFixed(1)} MB)`);
}
const { version } = JSON.parse(fs.readFileSync(path.join(dist, '..', 'package.json'), 'utf8'));
fs.writeFileSync(path.join(outDir, 'VERSION'), `@huggingface/transformers ${version}\n`);
fs.copyFileSync(path.join(dist, '..', 'LICENSE'), path.join(outDir, 'LICENSE'));
