# Bayan <span lang="ar">بيان</span>

**Bayan is a browser extension for prayer reminders and Quran revision.** It works in Microsoft Edge,
Google Chrome and other Chromium browsers (Manifest V3).

- **Prayer reminders.** Bayan shows today's prayer times for your location and sends a notification when
  each prayer begins.
- **Quran revision.** At random moments in your day, Bayan asks whether you want to revise a surah you
  have memorised. It shows the surah's name and first verse, and you recite the rest aloud. Your words
  appear as you say them. A wrong word triggers a short buzz without showing the answer, and the word
  is revealed after three failed attempts. Speech recognition runs on your computer: no audio leaves
  your browser. When you can't recite aloud, you can type the surah instead.

## Install

1. Download this repository (**Code → Download ZIP**, then extract it) or clone it with `git clone`.
2. Open `edge://extensions` (or `chrome://extensions`).
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the project folder.

No build step is needed. Edge 116 or Chrome 116 or newer is required.

## Use

### Prayer reminders
Click the Bayan icon in the toolbar and allow location access. The popup shows today's prayer times in
your location's timezone. A notification appears at each prayer time, and the times refresh every day.
Open the popup again after travelling to update your location.

### Quran revision
Quran revision is off until you turn it on:

1. Open **Settings**, from the link at the bottom of the popup.
2. Tick **Enabled** in the *Quran revision* section. The browser asks for microphone access, and the
   speech model is downloaded once (about 135 MB). It is then cached for offline use.
3. Choose the surahs to revise, the hours when prompts may appear, and how often they come.

Prompts appear every 45–120 minutes by default, and only while you are actively using the browser. Click
**Practice Quran recitation** in the popup to start a session right away. Surahs you recite well come
up less often, and those with mistakes come up more often. Your progress, settings and a JSON
export/import are under **Settings**.

**Can't recite aloud?** Choose **Write instead** when the prompt appears, or **Practice, can't recite**
in the popup, and type the surah word by word. Each word is checked when you press Space, with the
same buzz, attempts and reveal as reciting. Type with a normal Arabic keyboard: diacritics are
optional, and everyday spelling is accepted (`مالك` for مَٰلِكِ, `الصلاة` for ٱلصَّلَوٰةَ, `يا أيها` or `ياأيها`
for يَٰٓأَيُّهَا). Writing needs no microphone and no speech model.

| Setting | Default |
|---|---|
| Surahs in rotation | 93–114 (Al-Fatihah and Juz' Amma work offline; others download on first use) |
| Daily window | 09:00–22:00 |
| Prompt frequency | every 45–120 minutes |
| Attempts per word | 3 |
| Matching | Balanced (tolerates one-letter recognition slips in long words) |
| Error sound, volume | On, 60 % |

## Privacy

- Your location is sent only to the [AlAdhan API](https://aladhan.com/prayer-times-api) to get prayer times.
- Your voice is processed only inside the browser, by a Whisper model running on your computer.
- Quran text is downloaded from [alquran.cloud](https://alquran.cloud) for surahs that are not bundled,
  and the speech model from [Hugging Face](https://huggingface.co) on first use.
- Settings, statistics and caches stay in your browser's extension storage. Nothing is collected
  or sent anywhere else.

## Permissions

| Permission | Why |
|---|---|
| `geolocation` | Find your location for prayer times |
| `alarms`, `notifications` | Schedule and show prayer reminders and revision prompts |
| `storage`, `unlimitedStorage` | Keep prayer times, settings, statistics and the cached speech model |
| `offscreen` | A hidden page that uses the microphone and runs speech recognition |
| `idle` | Show revision prompts only while you are using the browser |
| `api.aladhan.com` | Fetch prayer times |
| `127.0.0.1`, `localhost` (optional) | Requested only if you choose the optional local speech server |

The microphone is not a manifest permission in Chromium. The browser asks for it when you enable Quran
revision, never at install.

## Troubleshooting

- **No prayer notifications.** Check that notifications are allowed for the browser in your operating
  system settings, and that location access was granted.
- **"Locating..." stays in the popup.** Make sure your device's location services are on.
- **The microphone is refused.** Allow it for the extension at `edge://settings/content/microphone`
  (or `chrome://settings/content/microphone`), then tick **Enabled** again.
- **Recognition is slow or wrong.** Under **Settings → Compute**, try *CPU (WASM)*. Bayan also
  switches to CPU by itself if your graphics card produces bad results.

## Project structure

```
├── manifest.json
├── background.js                service worker: prayer alarms, loads the Quran revision worker
├── prayer-times.js              AlAdhan API client
├── popup.html / popup.js / styles.css
├── options.html / options.css   settings page
├── icons/
├── bayan/                       Quran revision feature (self-contained)
│   ├── sw/                      scheduling, prompts, statistics
│   ├── session/                 recitation window
│   ├── offscreen/, asr/         microphone, voice detection, Whisper speech recognition
│   ├── shared/                  Arabic text matching, recitation tracker, storage
│   ├── options/, popup/         settings section and popup button
│   ├── data/                    bundled Quran text (Al-Fatihah, Juz' Amma)
│   ├── vendor/                  transformers.js and ONNX Runtime (bundled, as MV3 requires)
│   ├── assets/                  Amiri Quran font
│   └── server/                  optional local faster-whisper server
├── docs/                        technical notes and manual test plan
├── scripts/                     build and evaluation scripts (Node.js)
└── tests/                       unit tests
```

## Development

```sh
npm install
npm test          # unit tests
npm run setup     # re-vendor transformers.js and rebuild the bundled Quran text
```

How Quran revision works, how the speech model was chosen, latency measurements and how to bundle
more surahs: [docs/quran-revision.md](docs/quran-revision.md). Manual test plan:
[docs/TEST-PLAN.md](docs/TEST-PLAN.md).

To package the extension for a store, zip the folder without `node_modules/`, `docs/`, `scripts/`,
`tests/`, `bayan/server/` and the `package*.json` files.

## Credits

- Prayer times: [AlAdhan API](https://aladhan.com/prayer-times-api).
- Quran text: [Tanzil](https://tanzil.net) (Uthmani and Simple Clean editions), via
  [alquran.cloud](https://alquran.cloud).
- Speech model: [Tarteel AI's whisper-base-ar-quran](https://huggingface.co/tarteel-ai/whisper-base-ar-quran)
  (Apache-2.0), run with [transformers.js](https://github.com/huggingface/transformers.js).

Third-party licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

Bayan is released under the [MIT License](LICENSE). Bundled third-party components keep their own
licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
