// Bayan — session window controller: prompt -> recitation (karaoke view) -> summary.
// A session is either recited (speech recognition) or written (typed word by word).
(function () {
  'use strict';

  const { TARGET, SESSION, KEYS } = Bayan.Config;
  const { Store, QuranStore, RecitationTracker, Sounds, AsrEngine, Arabic } = Bayan;

  const params = new URLSearchParams(location.search);
  const sessionId = params.get('id');
  const $ = (id) => document.getElementById(id);
  const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  const toArabicDigits = (n) => String(n).replace(/\d/g, (d) => ARABIC_DIGITS[d]);

  const state = {
    session: null,
    mode: 'recite', // 'recite' | 'write'
    settings: null,
    chapter: null,
    tracker: null,
    sounds: null,
    epoch: 0,
    inPageEngine: null,
    modelReady: false,
    listening: false,
    startedAt: 0,
    finished: false,
    freshIds: new Set(),
    optimistic: 0, // words of the current utterance accepted from tentative results, not yet committed
    latency: []
  };

  const sw = (type, payload = {}) => chrome.runtime.sendMessage({ target: TARGET.worker, type, id: sessionId, ...payload });

  function show(view) {
    for (const id of ['prompt-view', 'session-view', 'summary-view']) $(id).hidden = id !== view;
  }

  function setStatus(stateName, text) {
    $('status').dataset.state = stateName;
    $('status-text').textContent = text;
  }

  function notice(text, kind = 'warn') {
    const el = $('notice');
    el.hidden = !text;
    el.textContent = text || '';
    el.classList.toggle('error', kind === 'error');
  }

  // ------------------------------------------------------------------ prompt

  function showPrompt() {
    show('prompt-view');
    $('btn-start').focus();
    const accept = async (mode) => {
      state.sounds.unlock();
      const result = await sw('bayan:accept', { mode });
      if (!result || !result.ok) return expire(result?.message);
      state.mode = mode;
      beginSession();
    };
    $('btn-start').onclick = () => accept('recite');
    $('btn-write').onclick = () => accept('write');
    $('btn-later').onclick = () => sw('bayan:snooze').finally(() => window.close());
    $('btn-skip').onclick = () => sw('bayan:skip-today').finally(() => window.close());
  }

  function expire(message = 'This practice prompt has expired.') {
    show('prompt-view');
    document.querySelector('.prompt-text').textContent = message;
    document.querySelector('#prompt-view .actions').hidden = true;
    setTimeout(() => window.close(), 2500);
  }

  // ------------------------------------------------------------------ session

  async function beginSession() {
    show('session-view');
    setStatus('starting', 'Loading text…');
    try {
      state.chapter = await QuranStore.getChapter(state.session.chapter);
    } catch (error) {
      setStatus('error', 'Text unavailable');
      notice(`Could not load surah ${state.session.chapter}: ${error.message}`, 'error');
      return;
    }
    state.tracker = new RecitationTracker(state.chapter, {
      attemptsPerWord: state.settings.attemptsPerWord,
      strictness: state.settings.strictness,
      givenVerses: SESSION.givenVerses,
      input: state.mode === 'write' ? 'typing' : 'speech'
    });
    const verb = state.mode === 'write' ? 'write' : 'recite';
    $('surah-name').textContent = state.chapter.name;
    $('surah-meta').textContent = `${state.chapter.number}. ${state.chapter.englishName} · ${state.chapter.ayahs.length} verses · ${verb} from verse 2`;
    $('transcript').hidden = state.mode === 'write' || !state.settings.showTranscript;
    render();

    state.startedAt = Date.now();
    if (state.mode === 'write') {
      startWriting();
      return;
    }
    setStatus('starting', 'Starting microphone…');
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
    const result = await sw('bayan:listen', { epoch: state.epoch }).catch((error) => ({ ok: false, message: error.message }));
    if (!result || !result.ok) {
      console.warn('[Bayan] offscreen capture failed, using this window instead:', result);
      await startInPageEngine();
    } else {
      state.listening = true;
    }
  }

  /** Fallback: run capture + ASR in this (visible) window, which can also show the mic prompt. */
  async function startInPageEngine() {
    await sw('bayan:release-offscreen', { force: true }).catch(() => {});
    state.inPageEngine = new AsrEngine({
      assetBase: chrome.runtime.getURL('bayan/'),
      emit: (event, payload) => onAsr({ event, ...payload })
    });
    try {
      await state.inPageEngine.listen(await Store.getEngineSettings(), state.epoch);
      state.listening = true;
    } catch (error) {
      setStatus('error', 'Microphone unavailable');
      const blocked = error.name === 'NotAllowedError' || error.name === 'SecurityError';
      notice(
        blocked
          ? 'Microphone access is blocked for Bayan. Allow it in the address-bar/site settings for this extension (or re-enable Bayan in Options), then try again.'
          : `Could not start the microphone: ${error.message}`,
        'error'
      );
    }
  }

  function onRuntimeMessage(msg) {
    if (!msg || msg.target !== TARGET.session || msg.type !== 'bayan:asr') return;
    if (state.inPageEngine) return; // a stale offscreen document; ignore
    onAsr(msg);
  }

  function onAsr(msg) {
    if (state.finished) return;
    switch (msg.event) {
      case 'status':
        onStatus(msg);
        break;
      case 'vad':
        if (state.modelReady) setStatus(msg.speaking ? 'speaking' : 'listening', msg.speaking ? 'Hearing you…' : 'Listening…');
        break;
      case 'level': {
        const pct = Math.max(0, Math.min(100, ((msg.db + 60) / 45) * 100));
        $('meter-fill').style.height = `${pct}%`;
        break;
      }
      case 'words':
        if (msg.epoch === state.epoch) onWords(msg);
        break;
      default:
        break;
    }
  }

  function onStatus(msg) {
    if (msg.state === 'loading') {
      const pct = Math.round((msg.progress || 0) * 100);
      setStatus('loading', msg.total ? `Loading model ${pct}%` : 'Loading model…');
      state.loadingSince = state.loadingSince || Date.now();
      // Loading from cache takes a second or two; only a real download lingers.
      if (Date.now() - state.loadingSince > 4000 && pct < 90) {
        notice('Downloading the speech model (first run only, cached afterwards). You can start reciting — audio is buffered.');
      }
    } else if (msg.state === 'ready') {
      state.modelReady = true;
      state.device = msg.device;
      notice('');
      setStatus('listening', 'Listening…');
    } else if (msg.state === 'listening' && state.modelReady) {
      setStatus('listening', 'Listening…');
    } else if (msg.state === 'fallback') {
      state.modelReady = false;
      state.loadingSince = Date.now();
      setStatus('loading', 'Switching to CPU…');
      notice('GPU speech recognition returned nothing on this machine — switched to CPU (WASM). This is remembered; change it under Settings → Compute.');
      sw('bayan:webgpu-broken', { reason: msg.reason }).catch(() => {});
    } else if (msg.state === 'error') {
      setStatus('error', msg.code === 'server' ? 'Server unreachable' : 'Recognition error');
      notice(msg.message, 'error');
    }
  }

  const MEASURED = new Set(['correct', 'part', 'glued', 'split', 'forgiven', 'mistake']);

  function collectMeasured(items, outcomes, out, final) {
    outcomes.forEach((outcome, i) => {
      if (MEASURED.has(outcome)) out.push({ ...items[i], final, last: i === items.length - 1 });
    });
  }

  /**
   * Two-speed acceptance:
   *  - committed words (two hypotheses agreed, or utterance ended) may count as mistakes;
   *  - tentative words (first sighting) are accepted only when they match the expected text,
   *    so correct recitation shows up one decode cycle sooner while a beep always needs confirmation.
   */
  function onWords(msg) {
    const tracker = state.tracker;
    state.freshIds.clear();
    const measured = [];
    let halted = false;

    // Words already accepted optimistically come back in the committed stream: skip them by position.
    const skip = Math.min(state.optimistic, msg.committed.length);
    state.optimistic -= skip;
    const committed = msg.committed.slice(skip);
    if (committed.length) {
      const result = tracker.feed(committed.map((c) => c.word));
      halted = result.halted;
      for (const event of result.events) handleTrackerEvent(event);
      collectMeasured(committed, result.outcomes, measured, Boolean(msg.final));
    }

    if (msg.final) {
      state.optimistic = 0;
    } else if (!halted && !tracker.done) {
      const tentative = msg.tentative || [];
      state.optimistic = Math.min(state.optimistic, tentative.length);
      // All but the last tentative word (fuzzy rules); the last one may still be half-spoken, so it
      // is taken only if it is exactly the expected word.
      const candidates = tentative.slice(state.optimistic, -1);
      let fullyConsumed = true;
      if (candidates.length) {
        const result = tracker.feed(candidates.map((c) => c.word), { penalize: false });
        state.optimistic += result.consumed;
        fullyConsumed = result.consumed === candidates.length;
        for (const event of result.events) handleTrackerEvent(event);
        collectMeasured(candidates, result.outcomes, measured, false);
      }
      const last = tentative[tentative.length - 1];
      if (last && fullyConsumed && state.optimistic === tentative.length - 1 && !tracker.done && tracker.isExactNext(last.word)) {
        const result = tracker.feed([last.word], { penalize: false });
        state.optimistic += result.consumed;
        for (const event of result.events) handleTrackerEvent(event);
        collectMeasured([last], result.outcomes, measured, false);
      }
    }

    render();
    if (measured.length) recordLatency(measured, msg, Date.now()); // after the DOM update
    if (state.settings.showTranscript) renderDebug(msg);
    if (halted) {
      // Everything heard after the mistake was spoken before the beep: drop it and start fresh.
      state.epoch += 1;
      state.optimistic = 0;
      resetAsr();
    }
    if (tracker.done) finish('completed');
    else saveSnapshot();
  }

  function renderDebug(msg) {
    const lat = state.latency.at(-1);
    const small = document.createElement('small');
    small.textContent =
      `${state.device || ''} · decode ${msg.decodeMs} ms for ${(msg.audioMs / 1000).toFixed(1)} s audio` +
      `${lat ? ` · word→display ${lat.lowerMs}–${lat.upperMs} ms` : ''}${msg.final ? ' · final' : ''}`;
    $('transcript').replaceChildren(document.createTextNode(msg.raw || ''), document.createElement('br'), small);
  }

  function handleTrackerEvent(event) {
    if (event.type === 'mistake') {
      state.sounds.error();
      const cursor = document.querySelector('.cursor');
      if (cursor) {
        cursor.classList.remove('shake');
        void cursor.offsetWidth;
        cursor.classList.add('shake');
      }
    } else if (event.unit !== undefined) {
      state.freshIds.add(event.unit);
    }
  }

  function resetAsr() {
    if (state.inPageEngine) {
      state.inPageEngine.reset(state.epoch);
    } else {
      chrome.runtime.sendMessage({ target: TARGET.offscreen, type: 'bayan:reset', epoch: state.epoch }).catch(() => {});
    }
  }

  /**
   * Latency of "finished a word -> display updated", bracketed per word that moved the display:
   *   lower = shownAt - heardBy   (first decode whose audio contained the word)
   *   upper = shownAt - notBefore (last decode whose audio did not contain it)
   * For the last word of an utterance that ended in silence, `exactMs` uses the VAD speech end.
   */
  function recordLatency(measured, msg, shownAt) {
    for (const m of measured) {
      const sample = {
        at: shownAt,
        lowerMs: Math.max(0, shownAt - m.heardBy),
        upperMs: Math.max(0, shownAt - m.notBefore),
        decodeMs: msg.decodeMs,
        audioMs: msg.audioMs,
        final: m.final,
        device: state.device || null
      };
      if (m.final && m.last && msg.speechEnd) sample.exactMs = Math.max(0, shownAt - msg.speechEnd);
      state.latency.push(sample);
    }
  }

  function saveSnapshot() {
    chrome.storage.session
      .set({ [KEYS.activeSnapshot]: { id: sessionId, summary: state.tracker.summary() } })
      .catch(() => {});
  }

  // ------------------------------------------------------------------ writing mode

  const LATIN = /[A-Za-z]/;

  function startWriting() {
    const input = $('type-input');
    $('type-area').hidden = false;
    setStatus('writing', 'Type the next word');
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        submitTyped(input.value);
      }
    });
    // Pasted text or on-screen keyboards can insert spaces without a keydown: check every word
    // that is complete (followed by a space) and keep the unfinished rest in the box.
    input.addEventListener('input', () => {
      input.classList.remove('wrong');
      if (!/\s/.test(input.value)) return;
      const pieces = input.value.split(/\s+/);
      const rest = pieces.pop();
      for (const piece of pieces) {
        if (!piece) continue;
        if (!submitTyped(piece)) return; // stopped at a mistake: the wrong word stays in the box
      }
      input.value = rest;
    });
    input.focus();
  }

  /**
   * Checks one typed word against the next expected word. Returns true when it was accepted.
   * A wrong word stays in the box, selected, so the next keystroke replaces it.
   */
  function submitTyped(raw) {
    const input = $('type-input');
    const typed = raw.trim();
    if (!typed || state.finished || state.tracker.done) return false;
    const word = Arabic.normalizeWord(typed);
    if (!word) {
      if (LATIN.test(typed)) notice('Switch your keyboard to Arabic to type the words (Windows: Alt + Shift).');
      input.select();
      return false;
    }
    notice('');
    state.freshIds.clear();
    const result = state.tracker.feed([word]);
    for (const event of result.events) handleTrackerEvent(event);
    const revealed = result.events.some((e) => e.type === 'revealed');
    render();

    if (result.halted && !revealed) {
      input.value = typed;
      input.classList.remove('wrong');
      void input.offsetWidth; // restart the shake animation
      input.classList.add('wrong');
      input.select();
    } else {
      input.value = '';
      input.classList.remove('wrong');
    }
    if (state.tracker.done) finish('completed');
    else saveSnapshot();
    return !result.halted;
  }

  // ------------------------------------------------------------------ rendering

  function render() {
    const tracker = state.tracker;
    const root = $('mushaf');
    const fragment = document.createDocumentFragment();

    for (const unit of tracker.units) {
      if (unit.status === 'hidden') break;
      const cls = unit.status === 'correct' && unit.failures > 0 ? 'retried' : unit.status;
      fragment.append(wordElement(unit, cls), ' ');
      const lastOfVerse = !tracker.units[unit.id + 1] || tracker.units[unit.id + 1].verse !== unit.verse;
      if (lastOfVerse) {
        const end = document.createElement('span');
        end.className = 'verse-end';
        end.textContent = `﴿${toArabicDigits(unit.verse)}﴾`;
        fragment.append(end, ' ');
      }
    }
    if (state.mode === 'write' && !tracker.done && tracker.partPos > 0) {
      const partial = document.createElement('span');
      partial.className = 'w correct';
      partial.textContent = tracker.current.parts.slice(0, tracker.partPos).join(' ');
      fragment.append(partial, ' ');
    }
    if (!tracker.done && tracker.current) fragment.append(cursorElement(tracker.current));

    root.replaceChildren(fragment);
    const cursor = root.querySelector('.cursor');
    if (cursor) cursor.scrollIntoView({ block: 'nearest' });

    const summary = tracker.summary();
    $('count-words').textContent = `${summary.wordsReached}/${summary.totalWords}`;
    $('count-mistakes').textContent = summary.mistakes;
    $('count-revealed').textContent = summary.revealed;
    $('progress-fill').style.width = `${summary.totalWords ? (100 * summary.wordsReached) / summary.totalWords : 100}%`;
  }

  function wordElement(unit, cls) {
    const span = document.createElement('span');
    span.className = `w ${cls}${state.freshIds.has(unit.id) ? ' fresh' : ''}`;
    span.textContent = unit.text;
    return span;
  }

  function cursorElement(unit) {
    const span = document.createElement('span');
    span.className = 'cursor';
    span.setAttribute('aria-label', 'next word');
    const failures = unit ? unit.failures : 0;
    for (let i = 0; i < state.settings.attemptsPerWord; i += 1) {
      const dot = document.createElement('span');
      dot.className = `dot${i < failures ? ' used' : ''}`;
      span.append(dot);
    }
    return span;
  }

  // ------------------------------------------------------------------ hint / finish

  function hint() {
    if (state.finished || !state.tracker || state.tracker.done) return;
    state.freshIds.clear();
    for (const event of state.tracker.revealCurrent()) handleTrackerEvent(event);
    render();
    if (state.mode === 'write') {
      $('type-input').value = '';
      $('type-input').classList.remove('wrong');
      $('type-input').focus();
    } else {
      state.epoch += 1;
      state.optimistic = 0;
      resetAsr();
    }
    if (state.tracker.done) finish('completed');
    else saveSnapshot();
  }

  async function finish(reason) {
    if (state.finished) return;
    state.finished = true;
    if (state.mode === 'write') {
      $('type-input').disabled = true;
    } else {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      if (state.inPageEngine) await state.inPageEngine.dispose().catch(() => {});
      else chrome.runtime.sendMessage({ target: TARGET.offscreen, type: 'bayan:stop' }).catch(() => {});
    }

    const summary = { ...state.tracker.summary(), durationMs: Date.now() - state.startedAt, reason, mode: state.mode };
    if (summary.completed) state.sounds.success();
    await Store.addLatencySamples(state.latency).catch(() => {});
    await sw('bayan:finish', { summary }).catch(() => {});

    showSummary(summary);
  }

  function showSummary(summary) {
    show('summary-view');
    $('summary-title').textContent = summary.completed ? 'Surah complete' : 'Session ended';
    $('summary-surah').textContent = state.chapter.name;
    $('sum-words-label').textContent = state.mode === 'write' ? 'Words written' : 'Words recited';
    $('sum-words').textContent = `${summary.wordsReached}/${summary.totalWords}`;
    $('sum-mistakes').textContent = summary.mistakes;
    $('sum-revealed').textContent = summary.revealed;
    const secs = Math.round(summary.durationMs / 1000);
    $('sum-time').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    $('summary-note').textContent =
      summary.mistakes === 0 && summary.revealed === 0 && summary.completed
        ? 'Flawless — this surah will come up less often.'
        : 'Surahs with more mistakes come up more often in the rotation.';
    $('btn-close').focus();
  }

  // ------------------------------------------------------------------ wiring

  function wireSessionControls() {
    $('btn-hint').onclick = hint;
    $('btn-end').onclick = () => finish('ended');
    $('btn-close').onclick = () => window.close();
    $('btn-another').onclick = async () => {
      await sw('bayan:practice-now', { mode: state.mode });
      window.close();
    };
    document.addEventListener('keydown', (e) => {
      if (!$('prompt-view').hidden && e.key === 'Escape') $('btn-later').click();
      else if (!$('session-view').hidden && e.key === 'Escape') finish('ended');
      else if (!$('session-view').hidden && (e.key === 'h' || e.key === 'H') && e.target !== $('type-input')) hint();
    });
    // Any click also unlocks audio output (autoplay policy) for the error sound.
    document.addEventListener('pointerdown', () => state.sounds && state.sounds.unlock(), { once: true });
  }

  async function init() {
    wireSessionControls();
    state.session = await sw('bayan:get-session').catch(() => null);
    if (!state.session) return expire();
    state.mode = state.session.mode === 'write' ? 'write' : 'recite';
    state.settings = await Store.getSettings();
    state.sounds = new Sounds({ enabled: state.settings.errorSound, volume: state.settings.volume });
    if (params.get('mode') === 'prompt' && state.session.state === 'prompt') showPrompt();
    else {
      state.sounds.unlock();
      beginSession();
    }
  }

  init();
})();
