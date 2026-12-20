// Bayan — AsrEngine: microphone -> VAD-gated utterances -> Whisper (worker or local server)
// -> StreamCommitter -> word events. Runs in the offscreen document (normal path) or directly
// in the session window (fallback when the offscreen document cannot open the microphone).
//
// Events (emit(event, payload)):
//   status { state: 'loading'|'ready'|'listening'|'error', progress?, device?, message?, code? }
//   vad    { speaking, at, speechEnd? }
//   level  { db, speaking }
//   words  { epoch, final, committed: [{ word, heardBy, notBefore }], tentative, raw, decodeMs, audioMs, audioEnd, speechEnd }
(function (root) {
  'use strict';

  const Bayan = (root.Bayan = root.Bayan || {});
  const { Arabic, EnergyVad, StreamCommitter } = Bayan;

  const SAMPLE_RATE = 16000;
  const FRAME_MS = 30;
  const PREROLL_FRAMES = 10; // 300 ms of audio kept before the detected speech start
  const PARTIAL_STEP = 0.6 * SAMPLE_RATE; // re-decode the growing utterance every >= 0.6 s of new audio
  const MIN_PARTIAL = 0.8 * SAMPLE_RATE;
  // Safety cap: force a cut (at the quietest frame of the last second) beyond this. Kept generous —
  // in testing a 6 s cap split words mid-verse and caused false mistakes.
  const MAX_UTTERANCE = 10 * SAMPLE_RATE;
  const MIN_VOICED_FRAMES = 5;
  const MUTE_AFTER_RESET_MS = 350; // covers the error beep so it is not transcribed
  const LEVEL_EVERY = 5; // frames between level events (~150 ms)
  // WebGPU health check: an utterance with this much voiced audio should never decode to nothing.
  // Two such empty results in a row on WebGPU => the GPU path is broken on this machine (driver or
  // kernel bug); reload on WASM and re-decode the affected audio.
  const HEALTH_MIN_VOICED_MS = 1200;
  const HEALTH_MAX_EMPTY = 2;
  const HALLUCINATIONS = new Set(Arabic.tokenize('اشتركوا القناة ترجمة نانسي قنقر للمشاهدة موسيقى'));

  function concatFrames(frames, length) {
    const out = new Float32Array(length);
    let offset = 0;
    for (const f of frames) {
      out.set(f, offset);
      offset += f.length;
    }
    return out;
  }

  function cleanWords(text) {
    const words = Arabic.tokenize(text).filter((w) => !HALLUCINATIONS.has(w));
    // Whisper sometimes loops on a word; the Quran never repeats a word more than twice in a row.
    return words.filter((w, i) => !(i >= 2 && w === words[i - 1] && w === words[i - 2]));
  }

  /** Empty, or mostly non-Arabic letters: what a broken GPU kernel produces (never real recitation). */
  function looksBroken(text, words) {
    if (!words.length) return true;
    const letters = String(text).match(/\p{L}/gu) || [];
    const arabic = letters.filter((c) => /[\u0600-\u06FF]/.test(c)).length;
    return letters.length > 0 && arabic / letters.length < 0.6;
  }

  function encodeWav(samples) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeStr = (o, s) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeStr(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, SAMPLE_RATE, true);
    view.setUint32(28, SAMPLE_RATE * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i += 1) {
      view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
    }
    return new Blob([buffer], { type: 'audio/wav' });
  }

  class AsrEngine {
    /**
     * @param {object} opts
     * @param {(event: string, payload: object) => void} opts.emit
     * @param {string} opts.assetBase  URL of the bayan/ folder, e.g. chrome.runtime.getURL('bayan/')
     */
    constructor({ emit, assetBase }) {
      this.emitFn = emit;
      this.assetBase = assetBase;
      this.worker = null;
      this.requests = new Map();
      this.nextRequestId = 1;
      this.loadKey = null;
      this.loadPromise = null;
      this.modelReady = false;
      this.settings = null;
      this.mic = null;
      this.readyInfo = {};
      this.emptyOnGpu = [];
      this.resetAudioState(0);
    }

    emit(event, payload = {}) {
      try {
        this.emitFn(event, payload);
      } catch (error) {
        console.warn('[Bayan] emit failed', error);
      }
    }

    resetAudioState(epoch) {
      this.epoch = epoch;
      this.vad = new EnergyVad({ frameMs: FRAME_MS, hangoverMs: 400 });
      this.committer = new StreamCommitter();
      this.preroll = [];
      this.utt = null;
      this.finals = [];
      this.muteUntil = 0;
      this.frameCount = 0;
      this.nextUtteranceId = 1;
    }

    // ---------------------------------------------------------------- model

    /** Loads (or re-uses) the model; resolves when it is ready to transcribe. */
    load(settings) {
      this.settings = settings;
      if (settings.backend === 'server') return this.loadServer(settings);
      const model = Bayan.Config.MODELS[settings.model];
      const devicePreference = settings.devicePreference || settings.device || 'auto';
      const key = `${model.id}@${model.revision}@${devicePreference}`;
      if (this.loadPromise && this.loadKey === key) return this.loadPromise;
      this.loadKey = key;
      this.modelReady = false;
      if (!this.worker) {
        this.worker = new Worker(`${this.assetBase}asr/asr-worker.js`, { type: 'module' });
        this.worker.onmessage = (e) => this.onWorkerMessage(e.data);
        this.worker.onerror = (e) => this.failLoad(new Error(e.message || 'ASR worker crashed'));
      }
      this.emit('status', { state: 'loading', progress: 0 });
      this.loadPromise = new Promise((resolve, reject) => {
        this.pendingLoad = { resolve, reject };
      });
      this.loadPromise.catch(() => {
        this.loadPromise = null;
        this.loadKey = null;
      });
      this.worker.postMessage({ type: 'load', model, devicePreference, localModelBase: settings.localModelBase || null });
      return this.loadPromise;
    }

    async loadServer(settings) {
      this.emit('status', { state: 'loading', progress: 0 });
      const response = await fetch(`${settings.serverUrl.replace(/\/$/, '')}/health`).catch(() => null);
      if (!response || !response.ok) {
        const error = new Error(`Local ASR server not reachable at ${settings.serverUrl}`);
        this.emit('status', { state: 'error', message: error.message, code: 'server' });
        throw error;
      }
      const info = await response.json().catch(() => ({}));
      this.modelReady = true;
      this.readyInfo = { device: 'server', model: info.model || 'faster-whisper' };
      this.emit('status', { state: 'ready', device: 'server', model: info.model || 'faster-whisper' });
      this.pump();
      return info;
    }

    failLoad(error) {
      if (this.pendingLoad) this.pendingLoad.reject(error);
      this.pendingLoad = null;
      this.emit('status', { state: 'error', message: error.message, code: 'model' });
    }

    onWorkerMessage(msg) {
      if (msg.type === 'progress') {
        this.emit('status', { state: 'loading', progress: msg.total ? msg.loaded / msg.total : 0, loaded: msg.loaded, total: msg.total });
      } else if (msg.type === 'ready') {
        this.modelReady = true;
        this.readyInfo = { device: msg.device, loadMs: msg.loadMs, warmupMs: msg.warmupMs };
        if (this.pendingLoad) this.pendingLoad.resolve(msg);
        this.pendingLoad = null;
        this.emit('status', { state: 'ready', device: msg.device, loadMs: msg.loadMs, warmupMs: msg.warmupMs });
        if (this.mic) this.emit('status', { state: 'listening' });
        this.pump();
      } else if (msg.type === 'result') {
        const request = this.requests.get(msg.id);
        this.requests.delete(msg.id);
        if (request) request.resolve(msg);
      } else if (msg.type === 'error') {
        if (msg.id && this.requests.has(msg.id)) {
          this.requests.get(msg.id).reject(new Error(msg.message));
          this.requests.delete(msg.id);
        } else {
          this.failLoad(new Error(msg.message));
        }
      }
    }

    async transcribe(audio) {
      if (this.settings.backend === 'server') {
        const t0 = performance.now();
        const response = await fetch(`${this.settings.serverUrl.replace(/\/$/, '')}/transcribe`, {
          method: 'POST',
          headers: { 'Content-Type': 'audio/wav' },
          body: encodeWav(audio)
        });
        if (!response.ok) throw new Error(`ASR server error ${response.status}`);
        const body = await response.json();
        return { text: body.text || '', ms: Math.round(performance.now() - t0) };
      }
      const id = this.nextRequestId++;
      return new Promise((resolve, reject) => {
        this.requests.set(id, { resolve, reject });
        this.worker.postMessage({ type: 'transcribe', id, audio }, [audio.buffer]);
      });
    }

    // ---------------------------------------------------------------- microphone

    async listen(settings, epoch = 0) {
      this.resetAudioState(epoch);
      this.load(settings).catch(() => {}); // errors are reported through status events
      await this.openMic();
      // The model may have been warmed up before this listener existed: announce it again.
      if (this.modelReady) this.emit('status', { state: 'ready', ...this.readyInfo });
    }

    async openMic() {
      if (this.mic) return;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      let ctx;
      try {
        ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
      } catch {
        ctx = new AudioContext();
      }
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      await ctx.audioWorklet.addModule(`${this.assetBase}asr/recorder-worklet.js`);
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'bayan-recorder');
      const sink = ctx.createGain();
      sink.gain.value = 0;
      node.port.onmessage = (e) => this.onFrame(e.data);
      source.connect(node);
      node.connect(sink); // keeps the graph pulled without producing sound
      sink.connect(ctx.destination);
      this.mic = { stream, ctx, source, node };
      if (ctx.state !== 'running') {
        throw Object.assign(new Error(`Audio context is ${ctx.state}`), { name: 'AudioContextSuspended' });
      }
    }

    onFrame(frame) {
      const at = Date.now();
      if (at < this.muteUntil) return;
      const result = this.vad.update(frame);
      this.frameCount += 1;
      if (this.frameCount % LEVEL_EVERY === 0) this.emit('level', { db: Math.round(result.db), speaking: result.speaking });

      if (result.event === 'start') {
        this.utt = {
          id: this.nextUtteranceId++,
          startAt: at - (this.preroll.length + 1) * FRAME_MS,
          frames: [...this.preroll],
          energies: this.preroll.map(() => -100),
          samples: this.preroll.reduce((n, f) => n + f.length, 0),
          lastDecoded: 0,
          voicedFrames: 0,
          lastFrameAt: at,
          voicedEndAt: at
        };
        this.preroll = [];
        this.emit('vad', { speaking: true, at });
      }

      if (this.utt) {
        this.utt.frames.push(frame);
        this.utt.energies.push(result.db);
        this.utt.samples += frame.length;
        this.utt.lastFrameAt = at;
        if (result.voiced) {
          this.utt.voicedFrames += 1;
          this.utt.voicedEndAt = at;
        }
        if (result.event === 'end') {
          this.emit('vad', { speaking: false, at, speechEnd: this.utt.voicedEndAt });
          this.finishUtterance(this.utt);
          this.utt = null;
        } else if (this.utt.samples >= MAX_UTTERANCE) {
          this.forceCut();
        }
      } else {
        this.preroll.push(frame);
        if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
      }
      this.pump();
    }

    finishUtterance(utt) {
      if (utt.voicedFrames >= MIN_VOICED_FRAMES) this.finals.push(utt);
    }

    /** Splits a very long utterance at its quietest frame within the last second. */
    forceCut() {
      const utt = this.utt;
      const searchFrom = Math.max(0, utt.frames.length - Math.round(1000 / FRAME_MS));
      let cut = utt.frames.length - 1;
      for (let i = searchFrom; i < utt.frames.length; i += 1) if (utt.energies[i] < utt.energies[cut]) cut = i;
      const tailFrames = utt.frames.slice(cut + 1);
      const cutAt = utt.lastFrameAt - tailFrames.length * FRAME_MS;
      const head = {
        ...utt,
        frames: utt.frames.slice(0, cut + 1),
        energies: utt.energies.slice(0, cut + 1),
        samples: (cut + 1) * utt.frames[0].length,
        lastFrameAt: cutAt,
        voicedEndAt: Math.min(utt.voicedEndAt, cutAt)
      };
      this.finishUtterance(head);
      this.utt = {
        id: this.nextUtteranceId++,
        startAt: cutAt,
        frames: tailFrames,
        energies: utt.energies.slice(cut + 1),
        samples: tailFrames.reduce((n, f) => n + f.length, 0),
        lastDecoded: 0,
        voicedFrames: tailFrames.length,
        lastFrameAt: utt.lastFrameAt,
        voicedEndAt: utt.lastFrameAt
      };
    }

    pump() {
      if (this.busy || !this.modelReady) return;
      let job = null;
      if (this.finals.length) {
        job = { utt: this.finals.shift(), final: true };
      } else if (this.utt && this.utt.samples >= MIN_PARTIAL && this.utt.samples - this.utt.lastDecoded >= PARTIAL_STEP) {
        job = { utt: this.utt, final: false };
      }
      if (!job) return;
      this.busy = true;
      const { utt, final } = job;
      const audio = concatFrames(utt.frames, utt.samples);
      utt.lastDecoded = utt.samples;
      const epoch = this.epoch;
      const audioEnd = utt.lastFrameAt;
      const audioMs = Math.round((audio.length / SAMPLE_RATE) * 1000);
      this.transcribe(audio)
        .then(({ text, ms }) => {
          if (epoch !== this.epoch) return;
          const cleaned = cleanWords(text);
          const broken = looksBroken(text, cleaned);
          if (final && this.checkGpuHealth(utt, broken)) return;
          const words = broken ? [] : cleaned; // never feed garbled output to the tracker
          const { committed, tentative } = this.committer.update(words, audioEnd, final, utt.startAt);
          this.emit('words', {
            epoch,
            final,
            committed,
            tentative,
            raw: text,
            decodeMs: ms,
            audioMs,
            audioEnd,
            speechEnd: final ? utt.voicedEndAt : null
          });
        })
        .catch((error) => this.emit('status', { state: 'error', message: error.message, code: 'decode' }))
        .finally(() => {
          this.busy = false;
          this.pump();
        });
    }

    /** @returns {boolean} true when the engine switched to WASM and will re-decode `utt`. */
    checkGpuHealth(utt, broken) {
      if (!['webgpu', 'hybrid'].includes(this.readyInfo.device) || (this.settings.devicePreference || 'auto') !== 'auto') return false;
      if (!broken) {
        this.emptyOnGpu = [];
        return false;
      }
      if (utt.voicedFrames * FRAME_MS < HEALTH_MIN_VOICED_MS) return false;
      this.emptyOnGpu.push(utt);
      if (this.emptyOnGpu.length < HEALTH_MAX_EMPTY) return false;
      const retry = this.emptyOnGpu;
      this.emptyOnGpu = [];
      this.emit('status', { state: 'fallback', device: 'wasm', reason: `${this.readyInfo.device} returned empty or non-Arabic transcripts for speech` });
      this.settings = { ...this.settings, devicePreference: 'wasm' };
      this.modelReady = false;
      this.loadPromise = null;
      this.loadKey = null;
      this.committer.reset();
      this.finals.unshift(...retry);
      this.load(this.settings).catch(() => {});
      return true;
    }

    /** Drop everything heard so far (after a mistake) and start fresh under a new epoch. */
    reset(epoch) {
      const keepVad = this.vad;
      this.resetAudioState(epoch);
      this.vad = keepVad;
      this.vad.speaking = false;
      this.vad.voicedRun = 0;
      this.muteUntil = Date.now() + MUTE_AFTER_RESET_MS;
    }

    async stop() {
      if (this.mic) {
        this.mic.stream.getTracks().forEach((t) => t.stop());
        await this.mic.ctx.close().catch(() => {});
        this.mic = null;
      }
      this.resetAudioState(this.epoch + 1);
    }

    async dispose() {
      await this.stop();
      if (this.worker) this.worker.terminate();
      this.worker = null;
      this.loadPromise = null;
      this.loadKey = null;
      this.modelReady = false;
    }
  }

  Bayan.AsrEngine = AsrEngine;
  Bayan.AsrEngine.cleanWords = cleanWords;
  Bayan.AsrEngine.looksBroken = looksBroken;
})(typeof globalThis !== 'undefined' ? globalThis : self);
