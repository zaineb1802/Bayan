// Offline ASR model evaluation for Bayan.
//
// Usage: node scripts/eval-asr.mjs <data-dir> [modelId[@dtype] ...]
//   <data-dir> must contain selected.json + audio/<i>.wav, produced by
//   `node scripts/eval-asr.mjs --download <data-dir>` (RetaSy/quranic_audio_dataset:
//   crowd-sourced, mostly non-native reciters, human-labelled correct / in_correct).
//
// Reports, per model: word error rate on recitations labelled "correct" (false-alarm risk),
// the share of "in_correct" recitations where at least one word is flagged (detection signal),
// and the mean decode time per clip (Node + onnxruntime-node on CPU; WASM in the browser is
// roughly 2-3x slower, WebGPU is usually faster).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Arabic = require('../bayan/shared/arabic.js');

const DEFAULT_MODELS = [
  'onnx-community/whisper-tiny@fp32+q8',
  'onnx-community/whisper-base@fp32+q8',
  'Sharjeelbaig/whisper-tiny-ar-quran-onnx@fp32+q8',
  'yaltaieh/whisper-base-ar-quran-onnx@fp32+q8',
  'yaltaieh/whisper-base-ar-quran-onnx@fp32+q4'
];

async function download(dir) {
  fs.mkdirSync(path.join(dir, 'audio'), { recursive: true });
  const rows = [];
  for (let offset = 0; offset < 1200; offset += 100) {
    const url = `https://datasets-server.huggingface.co/rows?dataset=RetaSy/quranic_audio_dataset&config=default&split=train&offset=${offset}&length=100`;
    const data = await (await fetch(url)).json();
    rows.push(...(data.rows || []).map((r) => r.row));
  }
  const selected = rows.filter(
    (r) => ['correct', 'in_correct'].includes(r.final_label) && Number(r.duration_ms) > 1500
  );
  for (const [i, row] of selected.entries()) {
    const buffer = Buffer.from(await (await fetch(row.audio[0].src)).arrayBuffer());
    fs.writeFileSync(path.join(dir, 'audio', `${i}.wav`), buffer);
  }
  fs.writeFileSync(path.join(dir, 'selected.json'), JSON.stringify(selected));
  console.log(`Downloaded ${selected.length} clips to ${dir}`);
}

function readWav(file) {
  const buf = fs.readFileSync(file);
  let offset = 12;
  let fmt;
  while (offset < buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      fmt = { channels: buf.readUInt16LE(offset + 10), rate: buf.readUInt32LE(offset + 12), bits: buf.readUInt16LE(offset + 22) };
    } else if (id === 'data') {
      if (!fmt || fmt.bits !== 16 || fmt.rate !== 16000) throw new Error(`Unsupported WAV ${file}`);
      const frames = size / 2 / fmt.channels;
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i += 1) out[i] = buf.readInt16LE(offset + 8 + i * 2 * fmt.channels) / 32768;
      return out;
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error(`No data chunk in ${file}`);
}

/** Word-level edit distance where "equal" is decided by `eq`. */
function wordErrors(hyp, ref, eq) {
  const d = Array.from({ length: hyp.length + 1 }, (_, i) => [i, ...new Array(ref.length).fill(0)]);
  for (let j = 0; j <= ref.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= hyp.length; i += 1) {
    for (let j = 1; j <= ref.length; j += 1) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (eq(hyp[i - 1], ref[j - 1]) ? 0 : 1));
    }
  }
  return d[hyp.length][ref.length];
}

const MATCHERS = {
  exact: (a, b) => a === b,
  strict: (a, b) => Arabic.wordsMatch(a, b, 'strict'),
  balanced: (a, b) => Arabic.wordsMatch(a, b, 'balanced'),
  lenient: (a, b) => Arabic.wordsMatch(a, b, 'lenient')
};

async function evaluate(dir, specs) {
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = process.env.BAYAN_MODEL_CACHE || path.join(dir, 'models');
  const selected = JSON.parse(fs.readFileSync(path.join(dir, 'selected.json'), 'utf8'));
  const clips = selected.map((row, i) => ({
    label: row.final_label,
    ref: Arabic.tokenize(row.Aya).filter((w) => w.length),
    audio: readWav(path.join(dir, 'audio', `${i}.wav`))
  }));
  const results = [];
  for (const spec of specs) {
    // "model@enc+dec", e.g. "x/y@fp32+q4". onnxruntime-node lacks ConvInteger, so the encoder
    // defaults to fp32 here (in the browser the WASM backend can run a q8 encoder too).
    const [model, dtypes = 'fp32+q8'] = spec.split('@');
    const [encoderDtype, decoderDtype = encoderDtype] = dtypes.split('+');
    const asr = await pipeline('automatic-speech-recognition', model, {
      dtype: { encoder_model: encoderDtype, decoder_model_merged: decoderDtype }
    });
    const stats = { model: spec, ms: 0, refWords: 0, errors: Object.fromEntries(Object.keys(MATCHERS).map((k) => [k, 0])), flaggedIncorrect: 0, flaggedCorrect: 0, nCorrect: 0, nIncorrect: 0, samples: [] };
    for (const clip of clips) {
      const t0 = performance.now();
      const out = await asr(clip.audio, { language: 'arabic', task: 'transcribe', max_new_tokens: 128 });
      stats.ms += performance.now() - t0;
      const hyp = Arabic.tokenize(out.text);
      const balancedErrors = wordErrors(hyp, clip.ref, MATCHERS.balanced);
      if (clip.label === 'correct') {
        stats.nCorrect += 1;
        stats.refWords += clip.ref.length;
        for (const [name, eq] of Object.entries(MATCHERS)) stats.errors[name] += wordErrors(hyp, clip.ref, eq);
        if (balancedErrors > 0) stats.flaggedCorrect += 1;
        if (stats.samples.length < 6 && balancedErrors > 0) stats.samples.push({ ref: clip.ref.join(' '), hyp: hyp.join(' ') });
      } else {
        stats.nIncorrect += 1;
        if (balancedErrors > 0) stats.flaggedIncorrect += 1;
      }
    }
    await asr.dispose();
    const row = {
      model: spec,
      'WER exact': pct(stats.errors.exact / stats.refWords),
      'WER strict': pct(stats.errors.strict / stats.refWords),
      'WER balanced': pct(stats.errors.balanced / stats.refWords),
      'WER lenient': pct(stats.errors.lenient / stats.refWords),
      'correct clips flagged': pct(stats.flaggedCorrect / stats.nCorrect),
      'in_correct clips flagged': pct(stats.flaggedIncorrect / stats.nIncorrect),
      'ms/clip': Math.round(stats.ms / clips.length)
    };
    results.push(row);
    console.log(JSON.stringify(row));
    for (const s of stats.samples) console.log(`   ref: ${s.ref}\n   hyp: ${s.hyp}`);
  }
  console.table(results);
}

const pct = (x) => `${(100 * x).toFixed(1)}%`;

const args = process.argv.slice(2);
if (args[0] === '--download') {
  await download(args[1]);
} else if (args[0]) {
  await evaluate(args[0], args.length > 1 ? args.slice(1) : DEFAULT_MODELS);
} else {
  console.log('Usage: node scripts/eval-asr.mjs [--download] <data-dir> [modelId@dtype ...]');
}
