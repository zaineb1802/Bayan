// Bayan — turns alquran.cloud responses into per-word chapter records.
//
// Each verse word is { t: <Uthmani text shown to the user>, m: [<Imla'i parts used for matching>] }.
// Uthmani spelling is what a memoriser sees in the mushaf; ASR output follows modern (Imla'i)
// spelling, so matching uses the quran-simple-clean edition. The two editions occasionally split
// words differently (Uthmani "يَٰٓأَيُّهَا" = simple "يا أيها"), hence `m` can hold several parts.
(function (root) {
  'use strict';

  const Bayan = (root.Bayan = root.Bayan || {});
  const Arabic = Bayan.Arabic || (typeof require === 'function' ? require('./arabic.js') : null);

  const API_BASE = 'https://api.alquran.cloud/v1';
  const DISPLAY_EDITION = 'quran-uthmani';
  const MATCH_EDITION = 'quran-simple-clean';
  const BASMALA = ['بسم', 'الله', 'الرحمن', 'الرحيم'];
  const MAX_PARTS = 3;

  function letterTokens(text) {
    return String(text || '').split(/\s+/).filter(Arabic.hasLetters);
  }

  function stripBasmala(tokens) {
    const head = tokens.slice(0, BASMALA.length).map(Arabic.normalizeWord);
    return head.join(' ') === BASMALA.join(' ') ? tokens.slice(BASMALA.length) : tokens;
  }

  /** Groups simple-edition tokens under Uthmani tokens (each Uthmani word takes 1..3 parts). */
  function alignVerse(displayTokens, matchTokens) {
    const n = displayTokens.length;
    const m = matchTokens.length;
    if (n === m) return displayTokens.map((t, i) => ({ t, m: [matchTokens[i]] }));
    if (m < n) return matchTokens.map((t) => ({ t, m: [t] }));

    const dispNorm = displayTokens.map((t) => Arabic.skeleton(Arabic.normalizeWord(t)));
    const matchNorm = matchTokens.map((t) => Arabic.normalizeWord(t));
    const cost = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(Infinity));
    const back = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    cost[0][0] = 0;
    for (let i = 1; i <= n; i += 1) {
      for (let j = 1; j <= m; j += 1) {
        for (let k = 1; k <= MAX_PARTS && k <= j; k += 1) {
          if (cost[i - 1][j - k] === Infinity) continue;
          const joined = Arabic.skeleton(matchNorm.slice(j - k, j).join(''));
          const c = cost[i - 1][j - k] + (1 - Arabic.similarity(dispNorm[i - 1], joined)) + (k - 1) * 0.05;
          if (c < cost[i][j]) {
            cost[i][j] = c;
            back[i][j] = k;
          }
        }
      }
    }
    if (cost[n][m] === Infinity) return matchTokens.map((t) => ({ t, m: [t] }));

    const words = new Array(n);
    for (let i = n, j = m; i > 0; i -= 1) {
      const k = back[i][j];
      words[i - 1] = { t: displayTokens[i - 1], m: matchTokens.slice(j - k, j) };
      j -= k;
    }
    return words;
  }

  /** Builds a chapter record from the two editions returned by /surah/{n}/editions/... */
  function buildChapter(displayEdition, matchEdition) {
    const number = displayEdition.number;
    const keepBasmala = number === 1 || number === 9;
    const ayahs = displayEdition.ayahs.map((ayah, index) => {
      let displayTokens = letterTokens(ayah.text);
      let matchTokens = letterTokens(matchEdition.ayahs[index].text);
      if (index === 0 && !keepBasmala) {
        displayTokens = stripBasmala(displayTokens);
        matchTokens = stripBasmala(matchTokens);
      }
      return { n: ayah.numberInSurah, words: alignVerse(displayTokens, matchTokens) };
    });
    return {
      number,
      name: displayEdition.name,
      englishName: displayEdition.englishName,
      translation: displayEdition.englishNameTranslation,
      ayahs
    };
  }

  async function fetchChapter(number, fetchImpl = fetch) {
    const url = `${API_BASE}/surah/${number}/editions/${DISPLAY_EDITION},${MATCH_EDITION}`;
    const response = await fetchImpl(url);
    if (!response.ok) throw new Error(`alquran.cloud request for surah ${number} failed: ${response.status}`);
    const body = await response.json();
    const [display, match] = body.data || [];
    if (body.code !== 200 || !display || !match || display.ayahs.length !== match.ayahs.length) {
      throw new Error(`alquran.cloud returned an invalid response for surah ${number}`);
    }
    return buildChapter(display, match);
  }

  /** Static metadata for the chapter picker (name + verse count), so the options page works offline. */
  const CHAPTER_NAMES = [
    'Al-Fatihah', 'Al-Baqarah', "Ali 'Imran", 'An-Nisa', "Al-Ma'idah", "Al-An'am", "Al-A'raf", 'Al-Anfal',
    'At-Tawbah', 'Yunus', 'Hud', 'Yusuf', "Ar-Ra'd", 'Ibrahim', 'Al-Hijr', 'An-Nahl', 'Al-Isra', 'Al-Kahf',
    'Maryam', 'Taha', 'Al-Anbya', 'Al-Hajj', "Al-Mu'minun", 'An-Nur', 'Al-Furqan', "Ash-Shu'ara", 'An-Naml',
    'Al-Qasas', "Al-'Ankabut", 'Ar-Rum', 'Luqman', 'As-Sajdah', 'Al-Ahzab', 'Saba', 'Fatir', 'Ya-Sin',
    'As-Saffat', 'Sad', 'Az-Zumar', 'Ghafir', 'Fussilat', 'Ash-Shuraa', 'Az-Zukhruf', 'Ad-Dukhan',
    'Al-Jathiyah', 'Al-Ahqaf', 'Muhammad', 'Al-Fath', 'Al-Hujurat', 'Qaf', 'Adh-Dhariyat', 'At-Tur',
    'An-Najm', 'Al-Qamar', 'Ar-Rahman', "Al-Waqi'ah", 'Al-Hadid', 'Al-Mujadila', 'Al-Hashr', 'Al-Mumtahanah',
    'As-Saf', "Al-Jumu'ah", 'Al-Munafiqun', 'At-Taghabun', 'At-Talaq', 'At-Tahrim', 'Al-Mulk', 'Al-Qalam',
    'Al-Haqqah', "Al-Ma'arij", 'Nuh', 'Al-Jinn', 'Al-Muzzammil', 'Al-Muddaththir', 'Al-Qiyamah', 'Al-Insan',
    'Al-Mursalat', "An-Naba", "An-Nazi'at", "'Abasa", 'At-Takwir', 'Al-Infitar', 'Al-Mutaffifin', 'Al-Inshiqaq',
    'Al-Buruj', 'At-Tariq', "Al-A'la", 'Al-Ghashiyah', 'Al-Fajr', 'Al-Balad', 'Ash-Shams', 'Al-Layl', 'Ad-Duhaa',
    'Ash-Sharh', 'At-Tin', "Al-'Alaq", 'Al-Qadr', 'Al-Bayyinah', 'Az-Zalzalah', "Al-'Adiyat", "Al-Qari'ah",
    'At-Takathur', "Al-'Asr", 'Al-Humazah', 'Al-Fil', 'Quraysh', "Al-Ma'un", 'Al-Kawthar', 'Al-Kafirun',
    'An-Nasr', 'Al-Masad', 'Al-Ikhlas', 'Al-Falaq', 'An-Nas'
  ];
  const VERSE_COUNTS = [
    7, 286, 200, 176, 120, 165, 206, 75, 129, 109, 123, 111, 43, 52, 99, 128, 111, 110, 98, 135, 112, 78, 118,
    64, 77, 227, 93, 88, 69, 60, 34, 30, 73, 54, 45, 83, 182, 88, 75, 85, 54, 53, 89, 59, 37, 35, 38, 29, 18, 45,
    60, 49, 62, 55, 78, 96, 29, 22, 24, 13, 14, 11, 11, 18, 12, 12, 30, 52, 52, 44, 28, 28, 20, 56, 40, 31, 50,
    40, 46, 42, 29, 19, 36, 25, 22, 17, 19, 26, 30, 20, 15, 21, 11, 8, 8, 19, 5, 8, 8, 11, 11, 8, 3, 9, 5, 4, 7,
    3, 6, 3, 5, 4, 5, 6
  ];

  function chapterInfo(number) {
    return { number, englishName: CHAPTER_NAMES[number - 1], verses: VERSE_COUNTS[number - 1] };
  }

  Bayan.QuranText = {
    API_BASE,
    letterTokens,
    alignVerse,
    buildChapter,
    fetchChapter,
    chapterInfo,
    CHAPTER_COUNT: 114,
    // Juz' 30 (Juz' Amma) is An-Naba (78) to An-Nas (114). Al-Fatihah is bundled as well.
    BUNDLED: [1, ...Array.from({ length: 37 }, (_, i) => 78 + i)],
    DEFAULT_ROTATION: Array.from({ length: 22 }, (_, i) => 93 + i)
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Bayan.QuranText;
})(typeof globalThis !== 'undefined' ? globalThis : self);
