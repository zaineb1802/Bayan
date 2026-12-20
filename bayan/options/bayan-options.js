// Bayan — options page section.
(function () {
  'use strict';

  const { TARGET, MODELS, KEYS } = Bayan.Config;
  const { Store, QuranStore, QuranText, Scheduler } = Bayan;
  const $ = (id) => document.getElementById(id);
  const SERVER_ORIGINS = ['http://127.0.0.1/*', 'http://localhost/*'];

  let settings = null;
  let cached = new Set();

  const sw = (type, payload = {}) => chrome.runtime.sendMessage({ target: TARGET.worker, type, ...payload });

  function setLine(id, text, kind = '') {
    const el = $(id);
    el.textContent = text;
    el.className = `status-line${kind ? ` ${kind}` : ''}`;
  }

  async function save(patch) {
    settings = await Store.saveSettings(patch);
    await sw('bayan:settings-changed').catch(() => {});
    await refreshStatus();
    return settings;
  }

  // ------------------------------------------------------------------ microphone

  async function micPermission() {
    try {
      return (await navigator.permissions.query({ name: 'microphone' })).state;
    } catch {
      return 'unknown';
    }
  }

  /** Asks for the microphone from this visible extension page; the grant then also covers the offscreen document. */
  async function requestMic() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      return true;
    } catch {
      return false;
    }
  }

  async function renderMicStatus() {
    const state = await micPermission();
    const text = {
      granted: 'Microphone: allowed.',
      prompt: 'Microphone: will be requested when you enable Quran revision.',
      denied: 'Microphone: blocked. Click the lock/extension icon in the address bar to allow it, then re-enable Bayan.'
    }[state] || 'Microphone: unknown.';
    setLine('bayan-mic-status', text, state === 'denied' ? 'error' : state === 'granted' ? 'ok' : '');
  }

  // ------------------------------------------------------------------ status

  async function refreshStatus() {
    const status = await sw('bayan:status').catch(() => null);
    if (!settings.enabled) {
      setLine('bayan-next', 'Scheduled prompts are off.');
    } else if (status && status.nextTriggerAt) {
      const when = new Date(status.nextTriggerAt);
      setLine('bayan-next', `Next prompt around ${when.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.`);
    } else {
      setLine('bayan-next', 'Next prompt: not scheduled yet.');
    }
  }

  // ------------------------------------------------------------------ form

  function fillForm() {
    $('bayan-enabled').checked = settings.enabled;
    $('bayan-window-start').value = settings.windowStart.padStart(5, '0');
    $('bayan-window-end').value = settings.windowEnd.padStart(5, '0');
    $('bayan-min').value = settings.minMinutes;
    $('bayan-max').value = settings.maxMinutes;
    $('bayan-prompt-style').value = settings.promptStyle;
    $('bayan-attempts').value = settings.attemptsPerWord;
    $('bayan-strictness').value = settings.strictness;
    $('bayan-sound').checked = settings.errorSound;
    $('bayan-volume').value = settings.volume;
    $('bayan-transcript').checked = settings.showTranscript;
    $('bayan-backend').value = settings.backend;
    $('bayan-server-url').value = settings.serverUrl;
    $('bayan-model').value = settings.model;
    $('bayan-device').value = settings.device;
    $('bayan-server-row').hidden = settings.backend !== 'server';
    $('bayan-model-row').hidden = settings.backend === 'server';
    $('bayan-device-row').hidden = settings.backend === 'server';
    renderDeviceHealth();
  }

  function wireForm() {
    $('bayan-model').replaceChildren(
      ...Object.entries(MODELS).map(([key, m]) => new Option(`${m.label} (~${m.downloadMB.wasm}–${m.downloadMB.hybrid} MB)`, key))
    );

    $('bayan-enabled').addEventListener('change', async (e) => {
      if (e.target.checked) {
        setLine('bayan-mic-status', 'Requesting microphone access…');
        if (!(await requestMic())) {
          e.target.checked = false;
          await renderMicStatus();
          setLine('bayan-mic-status', 'Quran revision needs the microphone to hear your recitation. Access was not granted.', 'error');
          return;
        }
        await save({ enabled: true });
        await renderMicStatus();
        QuranStore.seed().then(renderChapters).catch(() => {});
        downloadModel();
      } else {
        await save({ enabled: false });
      }
    });

    const bind = (id, key, parse = (v) => v, event = 'change') =>
      $(id).addEventListener(event, (e) => save({ [key]: parse(e.target.type === 'checkbox' ? e.target.checked : e.target.value) }).then(fillForm));
    bind('bayan-window-start', 'windowStart');
    bind('bayan-window-end', 'windowEnd');
    bind('bayan-min', 'minMinutes', Number);
    bind('bayan-max', 'maxMinutes', Number);
    bind('bayan-prompt-style', 'promptStyle');
    bind('bayan-attempts', 'attemptsPerWord', Number);
    bind('bayan-strictness', 'strictness');
    bind('bayan-sound', 'errorSound');
    bind('bayan-volume', 'volume', Number);
    bind('bayan-transcript', 'showTranscript');
    bind('bayan-model', 'model');
    $('bayan-device').addEventListener('change', async (e) => {
      await Store.clearDeviceHealth(); // an explicit choice resets the automatic GPU check
      await save({ device: e.target.value });
      fillForm();
    });
    bind('bayan-server-url', 'serverUrl');

    $('bayan-backend').addEventListener('change', async (e) => {
      if (e.target.value === 'server') {
        // Optional host permission, requested only when the local server is chosen.
        const granted = await chrome.permissions.request({ origins: SERVER_ORIGINS }).catch(() => false);
        if (!granted) {
          e.target.value = 'browser';
          setLine('bayan-model-status', 'Permission to reach localhost was not granted.', 'error');
          return;
        }
      }
      await save({ backend: e.target.value });
      fillForm();
    });

    $('bayan-test-sound').addEventListener('click', () => {
      const sounds = new Bayan.Sounds({ enabled: true, volume: Number($('bayan-volume').value) });
      sounds.error();
    });
    $('bayan-practice-now').addEventListener('click', () => sw('bayan:practice-now'));
    $('bayan-download').addEventListener('click', downloadModel);
  }

  async function renderDeviceHealth() {
    const stored = await chrome.storage.local.get(KEYS.deviceHealth);
    const health = stored[KEYS.deviceHealth];
    const el = $('bayan-device-health');
    if (!(health && health.webgpuBroken && settings.device === 'auto')) {
      el.replaceChildren();
      return;
    }
    const retest = document.createElement('button');
    retest.type = 'button';
    retest.className = 'small';
    retest.textContent = 'Re-test GPU';
    retest.addEventListener('click', async () => {
      await Store.clearDeviceHealth();
      await renderDeviceHealth();
      downloadModel();
    });
    el.replaceChildren(
      `GPU recognition returned empty results on this machine (${new Date(health.at).toLocaleDateString()}), so the CPU is used. `,
      retest
    );
  }

  // ------------------------------------------------------------------ model download / test

  let downloading = false;

  function onAsrMessage(msg) {
    if (!msg || msg.type !== 'bayan:asr' || msg.event !== 'status' || !downloading) return;
    if (msg.state === 'loading') {
      const pct = Math.round((msg.progress || 0) * 100);
      $('bayan-model-progress').style.width = `${pct}%`;
      const mb = msg.total ? ` (${(msg.loaded / 1e6).toFixed(0)}/${(msg.total / 1e6).toFixed(0)} MB)` : '';
      setLine('bayan-model-status', `Loading model… ${pct}%${mb}`);
    } else if (msg.state === 'ready') {
      downloading = false;
      $('bayan-model-progress').style.width = '100%';
      const timing = msg.device === 'server' ? '' : ` — load ${(msg.loadMs / 1000).toFixed(1)} s, warm-up ${(msg.warmupMs / 1000).toFixed(1)} s`;
      const where = { webgpu: 'GPU (WebGPU)', hybrid: 'GPU encoder + CPU decoder', server: 'local server', wasm: 'CPU (WASM)' }[msg.device] || msg.device;
      setLine('bayan-model-status', `Ready on ${where}${timing}.`, 'ok');
      sw('bayan:release-offscreen').catch(() => {});
    } else if (msg.state === 'error') {
      downloading = false;
      setLine('bayan-model-status', `Failed: ${msg.message}`, 'error');
      sw('bayan:release-offscreen').catch(() => {});
    }
  }

  async function downloadModel() {
    downloading = true;
    $('bayan-model-progress').style.width = '0';
    setLine('bayan-model-status', 'Starting…');
    const result = await sw('bayan:warmup').catch((error) => ({ ok: false, message: error.message }));
    if (!result || !result.ok) {
      downloading = false;
      setLine('bayan-model-status', `Failed: ${result?.message || 'no response'}`, 'error');
    }
  }

  // ------------------------------------------------------------------ chapters

  function parsePreset(preset) {
    if (preset === 'none') return [];
    const [a, b] = preset.split('-').map(Number);
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
  }

  async function renderChapters() {
    cached = new Set(await QuranStore.cachedNumbers().catch(() => []));
    const bundled = new Set(QuranText.BUNDLED);
    const selected = new Set(settings.chapters);
    const items = [];
    for (let n = 1; n <= QuranText.CHAPTER_COUNT; n += 1) {
      const info = QuranText.chapterInfo(n);
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = n;
      box.checked = selected.has(n);
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = n;
      const name = document.createElement('span');
      name.textContent = `${info.englishName} (${info.verses})`;
      label.append(box, num, name);
      if (cached.has(n) || bundled.has(n)) {
        const badge = document.createElement('span');
        badge.className = 'offline';
        badge.textContent = '●';
        badge.title = 'Available offline';
        label.append(badge);
      }
      items.push(label);
    }
    $('bayan-chapters').replaceChildren(...items);
  }

  async function setChapters(chapters) {
    await save({ chapters });
    await renderChapters();
    const missing = settings.chapters.filter((n) => !cached.has(n) && !QuranText.BUNDLED.includes(n));
    if (!missing.length) {
      setLine('bayan-chapter-status', `${settings.chapters.length} surahs selected.`);
      renderStats();
      return;
    }
    const result = await QuranStore.ensureChapters(missing, (done, total, n) =>
      setLine('bayan-chapter-status', `Downloading text ${done}/${total} (surah ${n})…`)
    );
    if (result.failed.length) {
      setLine('bayan-chapter-status', `Could not download ${result.failed.map((f) => f.number).join(', ')} — check your connection and tick them again.`, 'error');
    } else {
      setLine('bayan-chapter-status', `${settings.chapters.length} surahs selected, all available offline.`, 'ok');
    }
    await renderChapters();
    renderStats();
  }

  function wireChapters() {
    $('bayan-chapters').addEventListener('change', () => {
      const chapters = [...$('bayan-chapters').querySelectorAll('input:checked')].map((b) => Number(b.value));
      setChapters(chapters);
    });
    document.querySelectorAll('#bayan-settings [data-preset]').forEach((button) =>
      button.addEventListener('click', () => setChapters(parsePreset(button.dataset.preset)))
    );
  }

  // ------------------------------------------------------------------ stats + latency

  async function renderStats() {
    const stats = await Store.getStats();
    const now = Date.now();
    const weights = settings.chapters.map((n) => Scheduler.chapterWeight(stats[n], now));
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    const chance = new Map(settings.chapters.map((n, i) => [n, weights[i] / total]));
    const numbers = [...new Set([...Object.keys(stats).map(Number), ...settings.chapters])].sort((a, b) => a - b);
    const rows = numbers
      .filter((n) => stats[n] || chance.has(n))
      .map((n) => {
        const s = stats[n] || {};
        const tr = document.createElement('tr');
        const cells = [
          `${n}. ${QuranText.chapterInfo(n).englishName}`,
          s.attempts || 0,
          s.completed || 0,
          s.wordsReached ? ((100 * (s.mistakes || 0)) / s.wordsReached).toFixed(1) : '—',
          s.revealed || 0,
          s.lastSeen ? new Date(s.lastSeen).toLocaleDateString() : 'never',
          chance.has(n) ? `${(100 * chance.get(n)).toFixed(1)}%` : 'not in rotation'
        ];
        cells.forEach((value, i) => {
          const td = document.createElement('td');
          td.textContent = value;
          if (i > 0 && i < 5) td.className = 'num';
          tr.append(td);
        });
        return tr;
      });
    document.querySelector('#bayan-stats tbody').replaceChildren(...rows);
  }

  function percentile(values, p) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
  }

  async function renderLatency() {
    const samples = await Store.getLatencySamples();
    if (!samples.length) {
      setLine('bayan-latency', 'No measurements yet — complete a session first.');
      return;
    }
    const fmt = (ms) => (ms === null ? '—' : `${(ms / 1000).toFixed(2)} s`);
    const upper = samples.map((s) => s.upperMs);
    const lower = samples.map((s) => s.lowerMs);
    const exact = samples.filter((s) => Number.isFinite(s.exactMs)).map((s) => s.exactMs);
    const decode = samples.map((s) => s.decodeMs);
    setLine(
      'bayan-latency',
      `Word finished → display updated, last ${samples.length} words: median between ${fmt(percentile(lower, 50))} and ${fmt(percentile(upper, 50))}, ` +
        `90th percentile ≤ ${fmt(percentile(upper, 90))}. End-of-phrase words (exact, VAD-timed): median ${fmt(percentile(exact, 50))} ` +
        `(n=${exact.length}). Median decode ${fmt(percentile(decode, 50))}. Target: ≤ 3 s.`
    );
  }

  // ------------------------------------------------------------------ export / import

  function wireData() {
    $('bayan-export').addEventListener('click', async () => {
      const data = await Store.exportData();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `bayan-stats-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      setLine('bayan-data-status', 'Exported.', 'ok');
    });
    $('bayan-import').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const result = await Store.importData(JSON.parse(await file.text()));
        settings = await Store.getSettings();
        fillForm();
        await renderChapters();
        await renderStats();
        await renderLatency();
        await sw('bayan:settings-changed').catch(() => {});
        setLine('bayan-data-status', `Imported statistics for ${result.chapters} surahs.`, 'ok');
      } catch (error) {
        setLine('bayan-data-status', `Import failed: ${error.message}`, 'error');
      }
    });
    $('bayan-reset').addEventListener('click', async () => {
      if (!confirm('Delete all Quran revision statistics and latency measurements?')) return;
      await Store.resetStats();
      await renderStats();
      await renderLatency();
      setLine('bayan-data-status', 'Statistics cleared.');
    });
  }

  async function init() {
    settings = await Store.getSettings();
    wireForm();
    fillForm();
    wireChapters();
    wireData();
    chrome.runtime.onMessage.addListener(onAsrMessage);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes[KEYS.stats] || changes[KEYS.latency])) {
        renderStats();
        renderLatency();
      }
    });
    await Promise.all([renderMicStatus(), refreshStatus(), renderChapters(), renderStats(), renderLatency()]);
  }

  init();
})();
