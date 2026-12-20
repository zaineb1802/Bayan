// Bayan — shared constants, defaults and model presets.
(function (root) {
  'use strict';

  const Bayan = (root.Bayan = root.Bayan || {});

  const KEYS = {
    settings: 'bayan.settings',
    stats: 'bayan.stats',
    nextTriggerAt: 'bayan.nextTriggerAt',
    lastChapter: 'bayan.lastChapter',
    latency: 'bayan.latency',
    // chrome.storage.session (cleared when the browser closes)
    activeSession: 'bayan.activeSession',
    activeSnapshot: 'bayan.activeSnapshot', // progress written by the session window as it goes
    deviceHealth: 'bayan.deviceHealth' // set when WebGPU produced empty transcripts on this machine
  };

  const ALARMS = {
    trigger: 'bayan:trigger'
  };

  // Message `target`s. Every Bayan listener ignores messages addressed to someone else, and the
  // prayer-reminder listener only reacts to its own UPDATE_ALARMS type.
  const TARGET = {
    worker: 'bayan-sw',
    offscreen: 'bayan-offscreen',
    session: 'bayan-session'
  };

  // Checked against the Hugging Face hub (Dec 2026). Revisions are pinned so a model update
  // upstream can never silently change behaviour; bump them deliberately.
  const MODELS = {
    'quran-base': {
      label: 'Whisper base, fine-tuned on Quran recitation (Tarteel) — recommended',
      id: 'yaltaieh/whisper-base-ar-quran-onnx',
      revision: '05cf8f9453239feecbe4fa1682a33a9626a06794',
      dtype: {
        webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
        wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' }
      },
      downloadMB: { hybrid: 135, webgpu: 129, wasm: 76 }
    },
    'quran-tiny': {
      label: 'Whisper tiny, fine-tuned on Quran recitation — faster, less accurate',
      id: 'Sharjeelbaig/whisper-tiny-ar-quran-onnx',
      revision: 'cd93bdec117adc2f84d6c4ab91c10164a2e9bee9',
      dtype: {
        webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
        wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' }
      },
      downloadMB: { hybrid: 63, webgpu: 63, wasm: 40 }
    },
    'generic-base': {
      label: 'Whisper base, generic multilingual (baseline only)',
      id: 'onnx-community/whisper-base',
      revision: 'main',
      dtype: {
        webgpu: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
        wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' }
      },
      downloadMB: { hybrid: 130, webgpu: 115, wasm: 77 }
    }
  };

  const DEFAULT_SETTINGS = {
    enabled: false,
    windowStart: '09:00',
    windowEnd: '22:00',
    minMinutes: 45,
    maxMinutes: 120,
    chapters: Bayan.QuranText ? Bayan.QuranText.DEFAULT_ROTATION.slice() : [],
    attemptsPerWord: 3,
    errorSound: true,
    volume: 0.6,
    strictness: 'balanced',
    promptStyle: 'window', // 'window' | 'notification'
    model: 'quran-base',
    device: 'auto', // 'auto' (GPU encoder + CPU decoder if WebGPU is healthy, else CPU) | 'webgpu' | 'wasm'
    backend: 'browser', // 'browser' | 'server'
    serverUrl: 'http://127.0.0.1:8765',
    showTranscript: false
  };

  const SESSION = {
    givenVerses: 1, // first verse is shown, the rest is recited
    noSpeechTimeoutMs: 20000,
    promptTimeoutMs: 120000,
    snoozeMinutes: [10, 20],
    inactiveRetryMinutes: 5,
    windowSize: { width: 460, height: 620 }
  };

  Bayan.Config = { KEYS, ALARMS, TARGET, MODELS, DEFAULT_SETTINGS, SESSION };
  if (typeof module !== 'undefined' && module.exports) module.exports = Bayan.Config;
})(typeof globalThis !== 'undefined' ? globalThis : self);
