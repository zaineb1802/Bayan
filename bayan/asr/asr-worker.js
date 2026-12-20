// Bayan — Whisper inference worker (module worker, spawned by asr-engine.js).
// Messages in:  { type: 'load', model, localModelBase? } | { type: 'transcribe', id, audio }
// Messages out: { type: 'progress', loaded, total } | { type: 'ready', device, loadMs, warmupMs }
//               { type: 'result', id, text, ms } | { type: 'error', id?, message }
import { pipeline, env } from '../vendor/transformers/transformers.min.js';

// Everything executable is local (MV3 forbids remote code); only model weights are fetched.
env.backends.onnx.wasm.wasmPaths = new URL('../vendor/transformers/', import.meta.url).href;
// The manifest makes extension pages cross-origin isolated (COOP/COEP), which enables
// SharedArrayBuffer and therefore multi-threaded WASM; fall back to one thread otherwise.
env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
  ? Math.max(1, Math.min(6, Math.floor((navigator.hardwareConcurrency || 2) / 2)))
  : 1;
env.allowLocalModels = false;
env.useBrowserCache = true;

const SAMPLE_RATE = 16000;
let asr = null;
let loadedKey = null;
let loading = null;
let device = null;

/**
 * 'auto'   -> 'hybrid' when WebGPU is available, else 'wasm'
 * 'webgpu' -> everything on the GPU (fastest when it works; the decoder produced empty/garbled
 *             output on an Intel Iris Xe during testing, hence not the default)
 * 'wasm'   -> everything on the CPU (multi-threaded when cross-origin isolated)
 */
async function detectDevice(preference = 'auto') {
  if (preference === 'wasm') return 'wasm';
  let gpu = false;
  try {
    gpu = Boolean(self.navigator?.gpu && (await navigator.gpu.requestAdapter()));
  } catch {
    gpu = false;
  }
  if (!gpu) return 'wasm';
  return preference === 'webgpu' ? 'webgpu' : 'hybrid';
}

function progressTracker(expectedBytes) {
  // Only the .onnx weights matter for progress; the small JSON files finish first and would
  // otherwise make the bar jump to 100% before the real download starts. The Hugging Face CDN
  // does not expose Content-Length to extensions, so the expected size from config.js is used
  // as the denominator when the real total is unknown.
  const files = new Map();
  let lastPost = 0;
  return (event) => {
    if (!event.file || !event.file.endsWith('.onnx')) return;
    if (event.status !== 'progress' && event.status !== 'done') return;
    const entry = files.get(event.file) || { loaded: 0, total: 0 };
    if (event.status === 'progress') {
      entry.loaded = event.loaded || 0;
      entry.total = event.total || entry.total;
    } else {
      entry.loaded = entry.total || entry.loaded;
    }
    files.set(event.file, entry);
    const now = performance.now();
    if (now - lastPost < 150 && event.status === 'progress') return;
    lastPost = now;
    let loaded = 0;
    let total = 0;
    for (const f of files.values()) {
      loaded += f.loaded;
      total += f.total;
    }
    total = Math.max(total, expectedBytes, loaded);
    postMessage({ type: 'progress', loaded, total });
  };
}

function generationOptions(seconds) {
  return {
    language: 'arabic',
    task: 'transcribe',
    // ~2.5 words/s of recitation, ~2.5 tokens per Arabic word, plus headroom. Bounding the
    // decode length keeps latency predictable and cuts off Whisper repetition loops.
    max_new_tokens: Math.min(220, Math.ceil(seconds * 8) + 12)
  };
}

// 'hybrid' = encoder on WebGPU (one big fixed-size pass) + autoregressive decoder on WASM.
function placement(model, chosenDevice) {
  if (chosenDevice === 'hybrid') {
    return {
      device: { encoder_model: 'webgpu', decoder_model_merged: 'wasm' },
      dtype: { encoder_model: model.dtype.webgpu.encoder_model, decoder_model_merged: model.dtype.wasm.decoder_model_merged }
    };
  }
  return { device: chosenDevice, dtype: model.dtype[chosenDevice] };
}

async function createPipeline(model, chosenDevice) {
  return pipeline('automatic-speech-recognition', model.id, {
    revision: model.revision,
    ...placement(model, chosenDevice),
    progress_callback: progressTracker((model.downloadMB?.[chosenDevice] || 0) * 1e6)
  });
}

async function load({ model, localModelBase, devicePreference = 'auto' }) {
  const key = `${model.id}@${model.revision}@${devicePreference}`;
  if (asr && loadedKey === key) {
    postMessage({ type: 'ready', device, loadMs: 0, warmupMs: 0, cached: true });
    return;
  }
  if (localModelBase) {
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.localModelPath = localModelBase;
  }
  const t0 = performance.now();
  if (asr) await asr.dispose();
  asr = null;
  device = await detectDevice(devicePreference);
  try {
    asr = await createPipeline(model, device);
  } catch (error) {
    if (device === 'wasm') throw error;
    console.warn(`[Bayan] ${device} pipeline failed, falling back to WASM:`, error);
    device = 'wasm';
    asr = await createPipeline(model, device);
  }
  const loadMs = Math.round(performance.now() - t0);
  // Warm-up: the first run compiles WebGPU shaders / WASM kernels and is several times slower.
  const t1 = performance.now();
  await asr(new Float32Array(SAMPLE_RATE), generationOptions(1));
  loadedKey = key;
  postMessage({ type: 'ready', device, loadMs, warmupMs: Math.round(performance.now() - t1) });
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      loading = load(data);
      await loading;
    } else if (data.type === 'transcribe') {
      if (loading) await loading;
      if (!asr) throw new Error('Model not loaded');
      const t0 = performance.now();
      const output = await asr(data.audio, generationOptions(data.audio.length / SAMPLE_RATE));
      postMessage({ type: 'result', id: data.id, text: output.text || '', ms: Math.round(performance.now() - t0) });
    }
  } catch (error) {
    postMessage({ type: 'error', id: data.id, message: error?.message || String(error) });
  }
};
