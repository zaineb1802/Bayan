// Bayan — service-worker module (loaded by background.js via importScripts).
// Owns: prompt scheduling (chrome.alarms), activity / time-window checks, chapter selection,
// the prompt window or notification, the offscreen document's lifecycle and stats recording.
// Everything is wrapped in an IIFE so nothing leaks into the prayer-reminder globals.
importScripts(
  'bayan/shared/arabic.js',
  'bayan/shared/quran-text.js',
  'bayan/shared/config.js',
  'bayan/shared/scheduler.js',
  'bayan/shared/store.js',
  'bayan/shared/quran-store.js'
);

(function () {
  'use strict';

  const { KEYS, ALARMS, TARGET, SESSION } = Bayan.Config;
  const { Store, Scheduler } = Bayan;
  const OFFSCREEN_PATH = 'bayan/offscreen/offscreen.html';
  const PROMPT_TIMEOUT_ALARM = 'bayan:prompt-timeout';
  const NOTIFICATION_ID = 'bayan:prompt';

  // ------------------------------------------------------------------ scheduling

  async function schedule({ delayMinutes = null, at = null } = {}) {
    await chrome.alarms.clear(ALARMS.trigger);
    const settings = await Store.getSettings();
    if (!settings.enabled) {
      await chrome.storage.local.remove(KEYS.nextTriggerAt);
      return null;
    }
    const when = at ?? (delayMinutes !== null ? Date.now() + delayMinutes * 60000 : Scheduler.nextTriggerTime(settings));
    await chrome.alarms.create(ALARMS.trigger, { when });
    await chrome.storage.local.set({ [KEYS.nextTriggerAt]: when });
    return when;
  }

  /** Makes sure an alarm exists (alarms can be dropped across browser restarts). */
  async function ensureScheduled() {
    const settings = await Store.getSettings();
    if (!settings.enabled) return;
    const alarm = await chrome.alarms.get(ALARMS.trigger);
    if (!alarm) await schedule();
  }

  async function browserIsActive() {
    const state = await chrome.idle.queryState(60);
    if (state !== 'active') return false;
    try {
      const win = await chrome.windows.getLastFocused();
      return Boolean(win && win.focused && win.state !== 'fullscreen');
    } catch {
      return false;
    }
  }

  async function onTrigger() {
    const settings = await Store.getSettings();
    if (!settings.enabled) return;
    if (!Scheduler.inWindow(new Date(), settings.windowStart, settings.windowEnd)) {
      await schedule();
      return;
    }
    if ((await getActive()) || !(await browserIsActive())) {
      await schedule({ delayMinutes: SESSION.inactiveRetryMinutes });
      return;
    }
    if (!settings.chapters.length) {
      await schedule();
      return;
    }
    await startSession({ settings });
  }

  // ------------------------------------------------------------------ session state

  async function getActive() {
    const stored = await chrome.storage.session.get(KEYS.activeSession);
    return stored[KEYS.activeSession] || null;
  }

  async function setActive(session) {
    await chrome.storage.session.set({ [KEYS.activeSession]: session });
    return session;
  }

  async function clearActive() {
    await chrome.storage.session.remove([KEYS.activeSession, KEYS.activeSnapshot]);
    await chrome.alarms.clear(PROMPT_TIMEOUT_ALARM);
  }

  async function pickChapter(settings) {
    const stats = await Store.getStats();
    const stored = await chrome.storage.local.get(KEYS.lastChapter);
    return Scheduler.pickChapter(settings.chapters, stats, { lastChapter: stored[KEYS.lastChapter] ?? null });
  }

  /**
   * Starts a session. Without `immediate` the user is first asked whether to practise now
   * (prompt window or notification); the model is warmed up meanwhile to hide cold start.
   * `mode` is 'recite' (speech) or 'write' (typed answers, no microphone or model needed).
   */
  async function startSession({ settings, immediate = false, chapter = null, mode = 'recite' }) {
    const existing = await getActive();
    if (existing) {
      if (existing.windowId) await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
      return existing;
    }
    const s = settings || (await Store.getSettings());
    const picked = chapter || (await pickChapter(s)) || 112;
    const session = await setActive({
      id: crypto.randomUUID(),
      chapter: picked,
      state: immediate ? 'active' : 'prompt',
      mode: mode === 'write' ? 'write' : 'recite',
      createdAt: Date.now(),
      windowId: null
    });
    if (session.mode === 'recite') warmup().catch((error) => console.warn('[Bayan] warm-up failed', error));
    if (!immediate) await chrome.alarms.create(PROMPT_TIMEOUT_ALARM, { when: Date.now() + SESSION.promptTimeoutMs });

    if (!immediate && s.promptStyle === 'notification') {
      await chrome.notifications.create(NOTIFICATION_ID, {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: 'Bayan — time to revise your Quran',
        message: 'Recite a surah from memory now?',
        buttons: [{ title: 'Start' }, { title: 'Later' }],
        requireInteraction: true,
        priority: 1
      });
      return session;
    }
    return openWindow(session, immediate ? 'session' : 'prompt');
  }

  async function openWindow(session, mode) {
    const { width, height } = SESSION.windowSize;
    const placement = {};
    try {
      const anchor = await chrome.windows.getLastFocused();
      if (anchor && Number.isFinite(anchor.left)) {
        placement.left = Math.max(0, anchor.left + anchor.width - width - 24);
        placement.top = Math.max(0, anchor.top + 72);
      }
    } catch {
      // no anchor window: let the browser place it
    }
    const win = await chrome.windows.create({
      url: chrome.runtime.getURL(`bayan/session/session.html?id=${encodeURIComponent(session.id)}&mode=${mode}`),
      type: 'popup',
      width,
      height,
      focused: true,
      ...placement
    });
    return setActive({ ...session, windowId: win.id });
  }

  async function endSession({ summary = null, snoozeMinutes = null, skipToday = false } = {}) {
    const session = await getActive();
    if (session && summary && (summary.wordsReached > 0 || summary.mistakes > 0)) {
      await Store.recordSession(session.chapter, summary);
    }
    await clearActive();
    await chrome.notifications.clear(NOTIFICATION_ID).catch(() => {});
    await closeOffscreen();
    if (skipToday) {
      // Next day's window opening, plus up to 30 minutes of jitter.
      const settings = await Store.getSettings();
      const start = Scheduler.parseClock(settings.windowStart) ?? 0;
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(Math.floor(start / 60), start % 60, 0, 0);
      await schedule({ at: tomorrow.getTime() + Math.round(Math.random() * 30 * 60000) });
    } else if (snoozeMinutes !== null) {
      await schedule({ delayMinutes: snoozeMinutes });
    } else {
      await schedule();
    }
  }

  function randomSnooze() {
    const [lo, hi] = SESSION.snoozeMinutes;
    return lo + Math.random() * (hi - lo);
  }

  // ------------------------------------------------------------------ offscreen document

  let creatingOffscreen = null;

  async function hasOffscreen() {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
    });
    return contexts.length > 0;
  }

  async function ensureOffscreen() {
    if (await hasOffscreen()) return;
    if (!creatingOffscreen) {
      creatingOffscreen = chrome.offscreen
        .createDocument({
          url: OFFSCREEN_PATH,
          reasons: ['USER_MEDIA', 'WORKERS'],
          justification: 'Captures the microphone and runs on-device speech recognition for Quran recitation practice.'
        })
        .finally(() => {
          creatingOffscreen = null;
        });
    }
    await creatingOffscreen;
  }

  async function closeOffscreen() {
    if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
  }

  async function toOffscreen(message) {
    await ensureOffscreen();
    return chrome.runtime.sendMessage({ target: TARGET.offscreen, ...message });
  }

  async function warmup() {
    return toOffscreen({ type: 'bayan:warmup', settings: await Store.getEngineSettings() });
  }

  // ------------------------------------------------------------------ messages

  async function handleMessage(msg) {
    switch (msg.type) {
      case 'bayan:get-session': {
        const session = await getActive();
        return session && session.id === msg.id ? session : null;
      }
      case 'bayan:accept': {
        const session = await getActive();
        if (!session || session.id !== msg.id) return { ok: false, message: 'This session has expired.' };
        const mode = msg.mode === 'write' ? 'write' : 'recite';
        await setActive({ ...session, state: 'active', mode });
        await chrome.alarms.clear(PROMPT_TIMEOUT_ALARM);
        // Writing needs no speech model: free the one that was warming up during the prompt.
        if (mode === 'write') await closeOffscreen();
        return { ok: true, mode };
      }
      case 'bayan:listen': {
        const settings = await Store.getEngineSettings();
        return toOffscreen({ type: 'bayan:listen', settings, epoch: msg.epoch || 0 });
      }
      case 'bayan:webgpu-broken':
        await Store.markWebgpuBroken(msg.reason || 'empty transcripts');
        return { ok: true };
      case 'bayan:snooze':
        await endSession({ snoozeMinutes: randomSnooze() });
        return { ok: true };
      case 'bayan:skip-today':
        await endSession({ skipToday: true });
        return { ok: true };
      case 'bayan:finish': {
        const session = await getActive();
        if (!session || session.id !== msg.id) return { ok: false };
        await endSession({ summary: msg.summary });
        return { ok: true };
      }
      case 'bayan:release-offscreen':
        // force: the session window took over the microphone itself (fallback path).
        if (msg.force || !(await getActive())) await closeOffscreen();
        return { ok: true };
      case 'bayan:practice-now':
        await startSession({ immediate: true, chapter: msg.chapter || null, mode: msg.mode });
        return { ok: true };
      case 'bayan:warmup':
        await warmup();
        return { ok: true };
      case 'bayan:settings-changed':
        await schedule();
        return { ok: true };
      case 'bayan:status': {
        const stored = await chrome.storage.local.get(KEYS.nextTriggerAt);
        return { nextTriggerAt: stored[KEYS.nextTriggerAt] || null, active: await getActive() };
      }
      default:
        return { ok: false, message: `Unknown message ${msg.type}` };
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== TARGET.worker) return false;
    handleMessage(msg).then(sendResponse, (error) => {
      console.error('[Bayan]', msg.type, error);
      sendResponse({ ok: false, message: error.message });
    });
    return true;
  });

  // ------------------------------------------------------------------ browser events

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARMS.trigger) {
      void onTrigger();
    } else if (alarm.name === PROMPT_TIMEOUT_ALARM) {
      void (async () => {
        const session = await getActive();
        if (!session || session.state !== 'prompt') return;
        if (session.windowId) await chrome.windows.remove(session.windowId).catch(() => {});
        await endSession({ snoozeMinutes: randomSnooze() });
      })();
    }
  });

  chrome.windows.onRemoved.addListener((windowId) => {
    void (async () => {
      const session = await getActive();
      if (!session || session.windowId !== windowId) return;
      // Window closed without a proper finish: keep whatever progress the page saved.
      if (session.state === 'active') {
        const stored = await chrome.storage.session.get(KEYS.activeSnapshot);
        const snapshot = stored[KEYS.activeSnapshot];
        await endSession({ summary: snapshot && snapshot.id === session.id ? snapshot.summary : null });
      } else {
        await endSession({ snoozeMinutes: randomSnooze() });
      }
    })();
  });

  chrome.notifications.onButtonClicked.addListener((id, buttonIndex) => {
    if (id !== NOTIFICATION_ID) return;
    void (async () => {
      await chrome.notifications.clear(NOTIFICATION_ID);
      const session = await getActive();
      if (!session) return;
      if (buttonIndex === 0) {
        await setActive({ ...session, state: 'active' });
        await chrome.alarms.clear(PROMPT_TIMEOUT_ALARM);
        await openWindow({ ...session, state: 'active' }, 'session');
      } else {
        await endSession({ snoozeMinutes: randomSnooze() });
      }
    })();
  });

  chrome.notifications.onClicked.addListener((id) => {
    if (id !== NOTIFICATION_ID) return;
    void (async () => {
      await chrome.notifications.clear(NOTIFICATION_ID);
      const session = await getActive();
      if (!session) return;
      await setActive({ ...session, state: 'active' });
      await chrome.alarms.clear(PROMPT_TIMEOUT_ALARM);
      await openWindow({ ...session, state: 'active' }, 'session');
    })();
  });

  chrome.notifications.onClosed.addListener((id, byUser) => {
    if (id !== NOTIFICATION_ID || !byUser) return;
    void (async () => {
      const session = await getActive();
      if (session && session.state === 'prompt') await endSession({ snoozeMinutes: randomSnooze() });
    })();
  });

  chrome.runtime.onInstalled.addListener(() => {
    Bayan.QuranStore.seed().catch((error) => console.warn('[Bayan] seeding Quran text failed', error));
    void ensureScheduled();
  });

  chrome.runtime.onStartup.addListener(() => {
    void ensureScheduled();
  });
})();
