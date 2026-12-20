// Fetches the bundled chapters from alquran.cloud and writes bayan/data/quran-bundled.json.
// Usage: node scripts/build-quran.mjs [chapter ...]   (defaults to Al-Fatihah + Juz' Amma)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
require('../bayan/shared/arabic.js');
const QuranText = require('../bayan/shared/quran-text.js');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outFile = path.join(root, 'bayan', 'data', 'quran-bundled.json');
const requested = process.argv.slice(2).map(Number).filter((n) => n >= 1 && n <= 114);
const chapters = requested.length ? requested : QuranText.BUNDLED;

const result = {
  source: `${QuranText.API_BASE} (quran-uthmani + quran-simple-clean, Tanzil)`,
  generated: new Date().toISOString(),
  chapters: {}
};

for (const number of chapters) {
  const chapter = await QuranText.fetchChapter(number);
  const multiPart = chapter.ayahs.flatMap((a) => a.words).filter((w) => w.m.length > 1).length;
  console.log(`${number} ${chapter.englishName}: ${chapter.ayahs.length} verses${multiPart ? `, ${multiPart} multi-part words` : ''}`);
  result.chapters[number] = chapter;
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(result));
console.log(`Wrote ${outFile} (${(fs.statSync(outFile).size / 1024).toFixed(0)} KB)`);
