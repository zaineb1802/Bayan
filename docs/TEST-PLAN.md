# Bayan — manual test plan (Microsoft Edge)

This plan covers the Quran revision feature and checks that prayer reminders still work.

Run top to bottom on a fresh Edge profile (or after removing the extension). Each step lists what
you should see. Times assume a laptop microphone in a quiet room.

## 0. Prerequisites

- Edge 116 or newer (`edge://version`).
- Run `npm install && npm run setup` once if `bayan/vendor/` or `bayan/data/quran-bundled.json`
  is missing (both ship in the folder already).
- Optional: `npm test` should print `pass 18`, `fail 0`.

## 1. Manifest load and prayer features unchanged

1. Go to `edge://extensions`, turn on **Developer mode**, click **Load unpacked**, pick the project folder.
   - The extension loads with **no errors** (no red "Errors" button).
   - The permission summary has **no microphone** and no "read and change all your data on all websites".
2. Click **Inspect views: service worker**. In the console, run `chrome.alarms.getAll().then(console.log)`.
   - `periodic_update` (prayer) is present; no `bayan:trigger` yet (Quran revision is off by default).
3. Click the toolbar icon. Prayer times show as before, with a new **Practice Quran recitation** button and a **Settings** link at the bottom.
4. Optional regression: in the service worker console run
   `chrome.alarms.create('next_prayer:Fajr', { when: Date.now() + 3000 })` and wait 3 s. The usual prayer notification appears.

## 2. Microphone permission (requested on enable, not at install)

1. Open **Settings** (popup link, or right-click the icon → Extension options).
   - The status reads *"Microphone: will be requested when you enable Quran revision."*
2. Tick **Enabled**.
   - Edge shows a microphone prompt for the extension. Click **Allow**.
   - The status changes to *"Microphone: allowed."*, a *"Next prompt around …"* line appears, and the model download starts (~135 MB the first time; progress bar, then *"Ready on GPU encoder + CPU decoder — load x s, warm-up y s"*, or *"…CPU (WASM)…"* without WebGPU).
   - Note the device and the load and warm-up times for the latency section below.
   - Reload the page and click **Download & test model** again. It is now ready within a few seconds (cached).
3. Negative path: untick **Enabled**. Remove the mic grant (padlock or `edge://settings/content/microphone`, find the extension entry → **Block**), then tick **Enabled** again.
   - The box unticks itself, with *"Quran revision needs the microphone… Access was not granted."* Restore **Allow** afterwards.

## 3. Settings persist and drive scheduling

1. Set the window to cover now, for example **00:00 → 23:59**. Set frequency to **1 → 2** minutes.
   - *"Next prompt around …"* moves to one or two minutes from now.
2. Reload the options page. All values are kept.
3. Untick everything in **Surahs in rotation** except **112 Al-Ikhlas** and **113 Al-Falaq**.
4. Tick **Show live transcript & latency (debug)** for the tests below.
5. Tick surah **67 Al-Mulk** (not bundled).
   - *"Downloading text 1/1 (surah 67)…"*, then a green ● next to it. Untick it again.

## 4. Random prompt (scheduled trigger)

1. Keep using Edge normally (a focused, non-fullscreen window). Wait for the trigger.
   - A small **Bayan** window opens near the top-right: *"Time for a short revision…"* with **Start / Write instead / Later / Not today**. The surah name is **not** shown yet.
2. Click **Later**. The window closes, and the options page shows a next prompt 10–20 minutes later.
3. Idle check: set frequency back to 1–2 minutes, then switch to another app (Edge unfocused) until the time passes.
   - No window appears. When you come back, the prompt appears within about 5 minutes (retry interval).
4. Timeout: when a prompt appears, ignore it for 2 minutes. It closes by itself and reschedules.
5. **Prompt as: system notification**: the next prompt is a Windows notification with **Start / Later** buttons. **Start** opens the session window directly.

## 5. Full recitation round, no mistakes

1. Accept a prompt (or use **Practice now** in the popup or options).
   - The surah name (Arabic + English) and **verse 1** are shown. The status goes *Starting microphone… → Loading model… → Listening…*.
   - The dashed cursor box after verse 1 has three grey dots.
2. Recite verse 2 to the end at a normal pace.
   - The status pill turns solid teal (*"Hearing you…"*) while you speak.
   - Words appear one by one in green within about 1–3 s of saying each word. Grey "ghost" words may show briefly before turning green.
   - A ﴿n﴾ marker follows each completed verse.
3. Finish the surah.
   - A short chime, then the summary: *Surah complete*, words n/n, mistakes 0, revealed 0, time.
4. Open **Settings → Progress**. The surah has 1 session, 1 completed, 0.0 mistakes per 100 words, last practised today. Its pick chance drops relative to the other ticked surah.

## 6. Forced mistakes (3 attempts, then reveal)

Start a session for Al-Ikhlas (112). Verse 1 *قُلْ هُوَ ٱللَّهُ أَحَدٌ* is shown.

1. Say the first word of verse 2 correctly: **ٱللَّهُ**. It turns green.
2. Say a **wrong** word instead of *ٱلصَّمَدُ*, for example **الواحد**.
   - Within about 3 s: a low double buzz, the cursor shakes, and **one red dot** appears. The correct word is **not** shown. The mistake counter becomes 1.
3. Say another wrong word (**القيوم**). A second buzz and a second red dot.
4. Say a third wrong word (**الرحيم**). A third buzz, then **ٱلصَّمَدُ** appears highlighted in amber (revealed). The cursor moves on with fresh dots.
5. Continue correctly: **لَمْ يَلِدْ وَلَمْ يُولَدْ …**. Words go green again.
6. Repeat test: after a mistake, go back and re-recite the last few correct words, then the right word.
   - The repeated words cause **no** buzz, and the right word turns green with a dotted amber underline (correct after retry).
7. Skip test: skip a whole word (say **لَمْ يُولَدْ** instead of **لَمْ يَلِدْ**). A buzz.
8. Finish. The summary shows the mistakes and 1 revealed, and Progress shows the higher error rate. This surah now has a higher pick chance than a clean one.

Also check:
- **Hint** button (or the `H` key): reveals the next word immediately (counts as revealed).
- **End** (or `Esc`): ends early. The summary says *Session ended*, and partial progress is stored.
- Close the window with the X mid-surah. Progress so far still lands in the stats (from the saved snapshot).

## 7. Cold start and pauses

1. Restart Edge (the model is now in cache). Start a session immediately.
   - *"Loading model…"* is visible briefly, then *"Listening…"*. Speech said during loading is buffered and processed once the model is ready.
2. Start a session and stay silent for a few minutes, as if trying to remember the next word.
   - The window stays open on *Listening…* and never ends by itself. Then recite the next word: it is recognised as usual.
3. Click **End** without having recited anything: the session is not counted (no words), and a new prompt is scheduled.

## 8. Persistence, export and import

1. Restart Edge. Stats, settings and the next-prompt time survive. The trigger alarm is re-created if Edge dropped it.
2. **Export JSON** downloads `bayan-stats-YYYY-MM-DD.json` with `format: "bayan-export"`, settings, stats and latency.
3. **Reset statistics**: the table empties.
4. **Import JSON** with the exported file: the table is restored. Importing an unrelated JSON shows *"Import failed: Not a Bayan export file."*

## 9. Latency (target ≤ 3 s, finished word → display updated)

With the debug transcript on, every update shows `decode … ms for … s audio · word→display lo–hi ms`.

1. **Isolated-word test** (most precise): say one word of the surah, stop, then the next word after a 2-second pause, and so on.
   Each word ends an utterance, so the session records an *exact* VAD-timed latency.
2. **Continuous test**: recite normally for a whole surah.
3. Open **Settings → Latency**: median lower–upper bound, 90th percentile of the upper bound, and the exact end-of-phrase median.
   - Pass: the 90th percentile upper bound and the exact median are ≤ 3 s.
   - Export JSON includes every raw sample (`lowerMs`, `upperMs`, `exactMs`, `decodeMs`, `device`) for offline analysis.

## 10. GPU fallback (only if the GPU misbehaves)

If your GPU produces bad results, the first session shows *"GPU speech recognition returned nothing on this machine — switched to CPU (WASM)"*. Recitation continues (a few seconds slower), and Settings shows a **Re-test GPU** button. To force either path, use **Settings → Compute**.

## 11. Local server fallback (optional)

1. `pip install -r bayan/server/requirements.txt` and `python bayan/server/bayan_asr_server.py`.
2. Settings → **Engine: local faster-whisper server**. Edge asks for permission to access `127.0.0.1` and `localhost`. Allow it.
3. **Download & test model** reports *"Ready on local server."* Repeat test 6 and compare latency.
4. Stop the server and start a session. The status shows *"Server unreachable"* with the URL.

## 12. Writing mode (can't recite)

Use a Windows Arabic keyboard layout (Settings → Time & language → Language & region), switched with Alt + Shift.

1. From the prompt: when it appears, click **Write instead**.
   - The session opens with a text box in focus and *"Type the next word"*; there is no microphone meter.
   - `edge://extensions` → service worker console: `chrome.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']})` returns `[]` (the model is not loaded).
2. Type the next word without pressing Space: nothing is judged yet. Press Space: the word appears in the mushaf.
3. Type a wrong word and press Space: buzz, the box turns red and shakes, the word stays selected. Typing replaces it.
   After 3 wrong attempts the correct word is revealed (orange) and the box is cleared.
4. Type with and without diacritics, with أ or ا, ة or ه, ى or ي: all are accepted.
   On Al-Kafirun or Al-Infitar, type يا أيها as two words, then on another run as ياأيها: both are accepted.
5. Switch to the English keyboard and type a word: a notice asks you to switch to Arabic; no mistake is counted.
6. **Hint** reveals the next word and keeps the cursor in the box. **End** shows the summary with *Words written*.
7. From the popup: **Practice, can't recite** (between *Practice Quran recitation* and *Settings*) opens a writing session immediately, even when Quran revision is not enabled and no microphone was granted.
8. Settings → **Progress** counts the written session like a recited one.
