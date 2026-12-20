// Bayan — offscreen document: hosts the AsrEngine (microphone + Whisper worker) so the model can
// be warmed up while the "practice now?" prompt is still showing. Offscreen documents only get
// chrome.runtime, so settings arrive in messages and events go out as runtime broadcasts.
(function () {
  'use strict';

  const { TARGET } = Bayan.Config;

  const engine = new Bayan.AsrEngine({
    assetBase: chrome.runtime.getURL('bayan/'),
    emit: (event, payload) => {
      chrome.runtime.sendMessage({ target: TARGET.session, type: 'bayan:asr', event, ...payload }).catch(() => {
        // No session page listening (e.g. warm-up from the options page) – fine.
      });
    }
  });

  async function localModelBase(settings) {
    // Optional: models copied into bayan/models/<id>/ by scripts/fetch-model.mjs work fully offline.
    const model = Bayan.Config.MODELS[settings.model];
    const base = chrome.runtime.getURL('bayan/models/');
    try {
      const response = await fetch(`${base}${model.id}/config.json`);
      return response.ok ? base : null;
    } catch {
      return null;
    }
  }

  async function handle(msg) {
    switch (msg.type) {
      case 'bayan:warmup': {
        const settings = { ...msg.settings, localModelBase: await localModelBase(msg.settings) };
        engine.load(settings).catch(() => {});
        return { ok: true };
      }
      case 'bayan:listen': {
        const settings = { ...msg.settings, localModelBase: await localModelBase(msg.settings) };
        try {
          await engine.listen(settings, msg.epoch || 0);
          return { ok: true };
        } catch (error) {
          await engine.stop();
          return { ok: false, name: error.name, message: error.message };
        }
      }
      case 'bayan:reset':
        engine.reset(msg.epoch);
        return { ok: true };
      case 'bayan:stop':
        await engine.stop();
        return { ok: true };
      case 'bayan:ping':
        return { ok: true, modelReady: engine.modelReady, listening: Boolean(engine.mic) };
      default:
        return { ok: false, message: `Unknown message ${msg.type}` };
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== TARGET.offscreen) return false;
    handle(msg).then(sendResponse, (error) => sendResponse({ ok: false, message: error.message }));
    return true;
  });
})();
