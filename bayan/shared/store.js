// Bayan — settings, statistics and latency samples in chrome.storage.local.
(function (root) {
  'use strict';

  const Bayan = (root.Bayan = root.Bayan || {});
  const { KEYS, DEFAULT_SETTINGS, MODELS } = Bayan.Config;
  const LATENCY_CAP = 500;
  const EXPORT_FORMAT = 'bayan-export';

  function sanitizeSettings(raw) {
    const s = { ...DEFAULT_SETTINGS, ...(raw || {}) };
    const clampInt = (v, lo, hi, fallback) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
    };
    s.enabled = Boolean(s.enabled);
    s.minMinutes = clampInt(s.minMinutes, 1, 24 * 60, DEFAULT_SETTINGS.minMinutes);
    s.maxMinutes = clampInt(s.maxMinutes, s.minMinutes, 24 * 60, Math.max(s.minMinutes, DEFAULT_SETTINGS.maxMinutes));
    s.attemptsPerWord = clampInt(s.attemptsPerWord, 1, 9, DEFAULT_SETTINGS.attemptsPerWord);
    s.volume = Math.min(1, Math.max(0, Number(s.volume) || 0));
    s.errorSound = Boolean(s.errorSound);
    s.showTranscript = Boolean(s.showTranscript);
    s.chapters = [...new Set((Array.isArray(s.chapters) ? s.chapters : []).map(Number))]
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= 114)
      .sort((a, b) => a - b);
    if (!/^\d{1,2}:\d{2}$/.test(s.windowStart)) s.windowStart = DEFAULT_SETTINGS.windowStart;
    if (!/^\d{1,2}:\d{2}$/.test(s.windowEnd)) s.windowEnd = DEFAULT_SETTINGS.windowEnd;
    if (!['strict', 'balanced', 'lenient'].includes(s.strictness)) s.strictness = DEFAULT_SETTINGS.strictness;
    if (!['window', 'notification'].includes(s.promptStyle)) s.promptStyle = DEFAULT_SETTINGS.promptStyle;
    if (!MODELS[s.model]) s.model = DEFAULT_SETTINGS.model;
    if (!['browser', 'server'].includes(s.backend)) s.backend = DEFAULT_SETTINGS.backend;
    if (!['auto', 'webgpu', 'wasm'].includes(s.device)) s.device = DEFAULT_SETTINGS.device;
    return s;
  }

  async function getSettings() {
    const stored = await chrome.storage.local.get(KEYS.settings);
    return sanitizeSettings(stored[KEYS.settings]);
  }

  async function saveSettings(patch) {
    const next = sanitizeSettings({ ...(await getSettings()), ...patch });
    await chrome.storage.local.set({ [KEYS.settings]: next });
    return next;
  }

  async function getStats() {
    const stored = await chrome.storage.local.get(KEYS.stats);
    return stored[KEYS.stats] || {};
  }

  async function recordSession(chapter, summary) {
    const stats = await getStats();
    stats[chapter] = Bayan.Scheduler.applySession(stats[chapter], summary);
    await chrome.storage.local.set({ [KEYS.stats]: stats, [KEYS.lastChapter]: chapter });
    return stats[chapter];
  }

  async function addLatencySamples(samples) {
    if (!samples.length) return;
    const stored = await chrome.storage.local.get(KEYS.latency);
    const list = (stored[KEYS.latency] || []).concat(samples).slice(-LATENCY_CAP);
    await chrome.storage.local.set({ [KEYS.latency]: list });
  }

  async function getLatencySamples() {
    const stored = await chrome.storage.local.get(KEYS.latency);
    return stored[KEYS.latency] || [];
  }

  async function exportData() {
    const stored = await chrome.storage.local.get([KEYS.settings, KEYS.stats, KEYS.lastChapter, KEYS.latency]);
    return {
      format: EXPORT_FORMAT,
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: sanitizeSettings(stored[KEYS.settings]),
      stats: stored[KEYS.stats] || {},
      lastChapter: stored[KEYS.lastChapter] ?? null,
      latency: stored[KEYS.latency] || []
    };
  }

  function validStat(stat) {
    const numeric = ['attempts', 'completed', 'wordsReached', 'mistakes', 'revealed', 'lastSeen'];
    return stat && typeof stat === 'object' && numeric.every((k) => stat[k] === undefined || Number.isFinite(stat[k]));
  }

  /** Replaces stats (and optionally settings) from an export file. Throws on invalid input. */
  async function importData(data, { includeSettings = true } = {}) {
    if (!data || data.format !== EXPORT_FORMAT || typeof data.stats !== 'object') {
      throw new Error('Not a Bayan export file.');
    }
    const stats = {};
    for (const [chapter, stat] of Object.entries(data.stats)) {
      const n = Number(chapter);
      if (!Number.isInteger(n) || n < 1 || n > 114 || !validStat(stat)) throw new Error(`Invalid stats for chapter ${chapter}.`);
      stats[n] = { ...stat, history: Array.isArray(stat.history) ? stat.history.slice(-20) : [] };
    }
    const update = { [KEYS.stats]: stats };
    if (includeSettings && data.settings) {
      // Never import "enabled": microphone access has to be granted on this machine.
      const current = await getSettings();
      update[KEYS.settings] = sanitizeSettings({ ...data.settings, enabled: current.enabled });
    }
    await chrome.storage.local.set(update);
    return { chapters: Object.keys(stats).length };
  }

  /** Settings as sent to the ASR engine: resolves device 'auto' using the recorded WebGPU health. */
  async function getEngineSettings() {
    const settings = await getSettings();
    const stored = await chrome.storage.local.get(KEYS.deviceHealth);
    const health = stored[KEYS.deviceHealth];
    const devicePreference = settings.device === 'auto' && health && health.webgpuBroken ? 'wasm' : settings.device;
    return { ...settings, devicePreference };
  }

  async function markWebgpuBroken(reason) {
    await chrome.storage.local.set({ [KEYS.deviceHealth]: { webgpuBroken: true, reason, at: Date.now() } });
  }

  async function clearDeviceHealth() {
    await chrome.storage.local.remove(KEYS.deviceHealth);
  }

  async function resetStats() {
    await chrome.storage.local.remove([KEYS.stats, KEYS.lastChapter, KEYS.latency]);
  }

  Bayan.Store = {
    sanitizeSettings,
    getSettings,
    saveSettings,
    getStats,
    recordSession,
    addLatencySamples,
    getLatencySamples,
    exportData,
    importData,
    resetStats,
    getEngineSettings,
    markWebgpuBroken,
    clearDeviceHealth
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
