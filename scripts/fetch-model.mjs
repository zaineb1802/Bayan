// Optional: copies a model's ONNX files into bayan/models/<id>/ so the extension works without
// ever contacting huggingface.co (by default the model is downloaded on first use and cached).
// Usage: node scripts/fetch-model.mjs [preset]     (preset from bayan/shared/config.js, default quran-base)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
require('../bayan/shared/quran-text.js');
const { MODELS } = require('../bayan/shared/config.js');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const preset = process.argv[2] || 'quran-base';
const model = MODELS[preset];
if (!model) {
  console.error(`Unknown preset "${preset}". Available: ${Object.keys(MODELS).join(', ')}`);
  process.exit(1);
}

const SUFFIX = { fp32: '', fp16: '_fp16', q8: '_quantized', q4: '_q4', int8: '_int8', uint8: '_uint8' };
const files = new Set(['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json']);
for (const dtype of Object.values(model.dtype)) {
  for (const [name, type] of Object.entries(dtype)) files.add(`onnx/${name}${SUFFIX[type]}.onnx`);
}

const outDir = path.join(root, 'bayan', 'models', ...model.id.split('/'));
for (const file of files) {
  const target = path.join(outDir, file);
  if (fs.existsSync(target)) {
    console.log(`have ${file}`);
    continue;
  }
  const url = `https://huggingface.co/${model.id}/resolve/${model.revision}/${file}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, Buffer.from(await response.arrayBuffer()));
  console.log(`got  ${file} (${(fs.statSync(target).size / 1e6).toFixed(1)} MB)`);
}
console.log(`\nModel stored in ${outDir}. Reload the extension; it will be used instead of the network.`);
