# Quran revision: how it works

Technical notes on the Quran revision feature of Bayan: architecture, text alignment, the speech
model and how it was chosen, latency measurement, and how to add surahs. For installation and
everyday use, see the [README](../README.md). The manual test plan is in [TEST-PLAN.md](TEST-PLAN.md).

The feature lives in [`bayan/`](../bayan/) and is self-contained: the prayer reminder code only loads
it with one `importScripts` line in `background.js` and one script tag in the popup.

## Architecture

```
 chrome.alarms ──► service worker (bayan/sw/bayan-sw.js)
 (random 45–120 min,  • in daily window? browser focused & not idle/fullscreen? (chrome.idle)
  in time window)     • weighted chapter pick (bayan/shared/scheduler.js)
                      • creates offscreen doc + starts model warm-up  ◄── hides cold start
                      • opens prompt window (or notification)
                               │ Start
                               ▼
 session window (bayan/session/)            offscreen document (bayan/offscreen/)
 ┌──────────────────────────────┐ runtime  ┌──────────────────────────────────────────────┐
 │ RecitationTracker            │◄─────────│ AsrEngine (bayan/asr/asr-engine.js)          │
 │  • alignment to expected     │  words   │  mic → AudioWorklet (16 kHz mono, 30 ms)     │
 │    word sequence             │          │  → energy VAD (adaptive floor, 400 ms tail)  │
 │  • 3 attempts, reveal        │─────────►│  → utterance buffer, re-decoded every ≥0.6 s │
 │  • karaoke view, buzz        │  reset   │  → Whisper worker (transformers.js v3)       │
 │  • latency log               │          │  → StreamCommitter (LocalAgreement-2)        │
 └──────────────┬───────────────┘          └──────────────────────────────────────────────┘
                │ finish → stats (chrome.storage.local), reschedule, close offscreen
```

- **Service worker** (`bayan/sw/bayan-sw.js`, loaded from `background.js` with one `importScripts` line) owns
  scheduling, chapter selection, the offscreen document's lifecycle and recording stats. All state
  lives in `chrome.storage` (`bayan.*` keys) and survives worker restarts and browser restarts.
- **Offscreen document** (reasons `USER_MEDIA`, `WORKERS`) holds the microphone and a module
  Worker running Whisper. It is created when the prompt appears, so the model loads while you
  decide, and closed after the session to free about 300 MB.
- **Session window** is a small extension popup window, not an injected overlay. This works on every
  page (including `edge://` pages, PDFs and the new tab page), needs no `<all_urls>` host permission or
  content scripts, and is isolated from page CSS. If the offscreen document cannot open the mic,
  the window runs the same engine itself as a fallback, which also lets Edge show its permission prompt there.
- **Text alignment.** Whisper is utterance-level, so word feedback works like this:
  1. VAD gates the audio into utterances, and the growing utterance is re-transcribed about every 1–1.5 s.
  2. Consecutive hypotheses are aligned (word edit distance), and a word is *committed* once two
     hypotheses agree and it is not the last word still being spoken. Everything is committed when the
     VAD detects the end of the utterance.
  3. The tracker walks the expected word list. Committed words can count as mistakes. Tentative
     (first-sighting) words are accepted only if they match, so correct words appear one decode cycle
     sooner and a buzz always needs confirmation.
  4. Repeats of earlier words are ignored (reciters go back after a mistake), and so are isti'adha and
     basmala at the start. Other tolerated cases: ASR splitting or merging adjacent words, and a dropped one- or
     two-letter particle (forgiven, shown dimmed).
  5. After a mistake, everything heard in the same breath is discarded: it was said before you could
     hear the buzz. The mic is muted for 350 ms so the buzz itself isn't transcribed.
- **Normalisation** (`bayan/shared/arabic.js`): tashkeel, Quranic marks and tatweel are stripped, and
  alef, hamza, ya and ta-marbuta variants are folded. Matching uses the Imla'i edition (`quran-simple-clean`),
  which is the spelling Whisper outputs. Display uses the Uthmani edition. The two editions occasionally split words
  differently (Uthmani `يَٰٓأَيُّهَا` is simple `يا أيها`), so each displayed word carries its matching parts.
  The **Matching** setting chooses *strict* (exact after normalisation), *balanced* (default: one ASR
  letter slip allowed in words of 5+ letters) or *lenient*.

## Speech model: choice and evaluation

Candidate models were evaluated with [scripts/eval-asr.mjs](../scripts/eval-asr.mjs) (transformers.js v3
in Node) on two sets:

- **Studio**: 66 verses from Al-Fatihah, Al-Qadr, Al-'Asr, Al-Kawthar, Al-Ikhlas, Al-Falaq and An-Nas,
  recited by Husary and Alafasy (everyayah.com).
- **Amateur**: 72 recitations labelled *correct* from `RetaSy/quranic_audio_dataset`, recorded by
  crowd-sourced, mostly non-native reciters on phones. This is a deliberately hard worst case.

| Model (transformers.js ONNX) | Download | WER studio | WER amateur |
|---|---|---|---|
| Whisper tiny, Quran fine-tune (`Sharjeelbaig/whisper-tiny-ar-quran-onnx`) | 40–63 MB | 1.4 % | 84.5 % |
| **Whisper base, Quran fine-tune (`yaltaieh/whisper-base-ar-quran-onnx`, q8 decoder)** | **76–135 MB** | **0.0 %** | **64.1 %** |
| same, q4 decoder (used by the GPU-only placement) | 129 MB | 0.0 % | 66.2 % |
| Whisper base, generic multilingual (`onnx-community/whisper-base`) | 77–130 MB | 49.6 % | 227.6 % (hallucinated insertions) |

WER here is exact-word after normalisation. The tracker's matching is more forgiving, for example
about `يا ايها` versus `يايها`, so these figures overstate the errors you would actually see.

**Choice: Whisper base fine-tuned on Quran recitation** (Tarteel's `whisper-base-ar-quran`,
Apache-2.0, ONNX export pinned to a fixed revision). It is perfect on clean recitation, clearly ahead
of tiny on difficult audio, and small enough to run in the browser. The generic multilingual models
are not trained on tartil and do much worse. Faster-whisper on a local server is supported as an
optional backend ([`bayan/server/`](../bayan/server/)), but the in-browser model meets the accuracy and latency goals,
so it stays the default and no server is needed.

**Runtime placement** (measured in headless Edge 159 on an Intel Iris Xe laptop with 12 threads, per
3–6 s verse):

| Placement | Result |
|---|---|
| everything on WebGPU | **broken**: q4 decoder gives empty text, q8 decoder gives gibberish |
| WASM, single thread | correct, 3.5–6.9 s |
| WASM, 4 threads (cross-origin isolated) | correct, 2.6–2.9 s |
| **hybrid: encoder on WebGPU + decoder on WASM** (default *auto*) | **correct, 0.95–1.4 s** |

The manifest makes extension pages cross-origin isolated (COOP/COEP), which multi-threaded WASM requires.
*auto* uses the hybrid placement and has a health check: if two clearly voiced utterances decode to
nothing or to non-Arabic text, the engine reloads on WASM, re-decodes that audio and remembers the
decision. **Settings → Compute** overrides this.

## Latency (target ≤ 3 s from finishing a word to the display update)

Whisper has no word timestamps here, so each displayed word gets a bracket:
- **lower** = display time − end of the audio in the first decode that contained the word;
- **upper** = display time − end of the audio in the last decode that did not contain it;
- **exact** = display time − VAD speech end, for the last word before a pause, where the end of the word is known.

All timestamps use `Date.now()` and are recorded after the DOM update. The last 500 samples are kept, shown under
**Settings → Latency** and included in the JSON export. For the most precise check, say one word and
pause: every word then gets an exact measurement.

Automated end-to-end runs (headless Edge, fake microphone playing Husary's Al-Ikhlas 2–4, hybrid
placement): **lower p50 1.5–1.6 s, mid-bracket p50 2.2–2.4 s, upper p50 2.8–3.2 s**, exact 2.4–3.3 s.
Median decode time was 1.5 s. Slow, elongated reciting styles finish words later, so latency is measured from
the end of the word.

## Adding more chapters

- **From Settings:** tick any surah under *Surahs in rotation*. Its text is downloaded once from
  alquran.cloud (Uthmani + simple editions), split into words and cached in IndexedDB (`bayan` →
  `chapters`). A green ● marks surahs available offline.
- **Bundled:** `node scripts/build-quran.mjs 1 67 78 79 …` rebuilds
  `bayan/data/quran-bundled.json` with any list (default: Al-Fatihah + Juz' Amma, 78–114). The default
  rotation is 93–114.
- Selection weights adapt automatically. A surah's chance is proportional to
  `(0.05 + (mistakes + revealed + 1) / (words recited + 10)) × (1 + min(days since seen, 14) / 7)`.
  It is 6–7× lower for the surah you just practised, and the current pick chances are shown under **Progress**.

## Files

```
bayan/
├── sw/bayan-sw.js          scheduling, prompt, offscreen lifecycle, stats
├── offscreen/              offscreen document hosting the ASR engine
├── asr/                    asr-engine.js (mic, VAD, decode loop), asr-worker.js (Whisper), recorder-worklet.js
├── session/                prompt + recitation + summary window, synthesized sounds
├── options/                Settings section (options.html includes it)
├── popup/                  "Practice now" entry in the toolbar popup
├── shared/                 arabic.js, quran-text.js, quran-store.js (IndexedDB), tracker.js,
│                           stream-commit.js, vad.js, scheduler.js, store.js, config.js
├── data/quran-bundled.json Al-Fatihah + Juz' Amma (Tanzil text via alquran.cloud)
├── vendor/transformers/    transformers.js 3.8.1 + ONNX Runtime WASM (MV3 forbids remote code)
├── assets/                 Amiri Quran font (OFL)
└── server/                 optional faster-whisper server
```

## Writing mode

For when you can't recite aloud. **Write instead** on the prompt, or **Practice, can't recite** in the
popup, opens the same session with a text box instead of the microphone.

- **When a word is checked.** Only when you finish it with Space or Enter, never while typing. Text
  pasted or entered from an on-screen keyboard is checked word by word in the same way.
- **Feedback.** A wrong word buzzes, shakes the box and stays selected, so the next keystroke replaces
  it. After the configured number of attempts the word is revealed. Hint and End work as in reciting.
- **Matching typed Arabic.** Typed words go through the same normalisation as speech: harakat and
  tatweel are removed, and hamza forms, ة/ه and ى/ي are folded. They are compared with the Tanzil
  *simple-clean* edition, which uses modern standard spelling, not the Uthmani script. Uthmani words
  that the simple edition splits (يَٰٓأَيُّهَا = يا أيها) can be typed as one word or two. The unit tests
  type seven surahs, including Al-Fatihah, on a standard keyboard and accept them in *strict* mode.
- **Stricter than speech.** The allowances for speech-recognition errors are switched off: a skipped
  short word (such as `من`) or a retyped earlier word counts as a mistake. Isti'adha and basmala typed
  at the very start are still ignored.
- **No model.** Choosing Write instead closes the offscreen document that was warming up the
  speech model. The popup button never starts it.
- **Statistics.** Written sessions count towards the same per-surah statistics and pick chances, and
  each history entry records `mode: "write"` or `"recite"`.
- **Notification prompts.** System notifications allow only two buttons (Start, Later), so writing is
  offered in the prompt window and the popup, not in the notification.

## Design notes

- **Microphone permission.** Chromium has no `microphone` extension permission, so it cannot be
  declared in `optional_permissions`. Access is requested when you tick **Enabled** in Settings (a
  `getUserMedia` call on the Settings page), never at install. The grant also covers the offscreen
  document.
- **Window instead of an injected overlay**: see Architecture. A system-notification prompt is
  available under **Prompt as**.
- **No time limit while reciting.** Once started, a session waits as long as you need to recall the
  next word, and ends only when you finish the surah, click **End** or close the window. A session
  with no recited words is not counted, and the next prompt is rescheduled.
- **Bundled text.** Al-Fatihah and all of Juz' Amma (78–114) ship with the extension, so the default
  rotation (93–114) works offline.

## Development

```sh
npm install          # dev dependency: @huggingface/transformers (for vendoring and evaluation)
npm run setup        # re-vendor transformers.js and rebuild the bundled Quran text
npm test             # unit tests (node --test)
npm run eval -- --download <dir>   # download evaluation clips and measure WER
npm run fetch-model  # optional: store the model in bayan/models/ for offline use (git-ignored)
```

The outputs of `npm run setup` are committed, so loading the extension needs no build step.
