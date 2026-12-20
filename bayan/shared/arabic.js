// Bayan — Arabic text normalisation and word similarity.
// Classic script: usable from importScripts (service worker), <script> tags and Node (require).
(function (root) {
  'use strict';

  const Bayan = (root.Bayan = root.Bayan || {});

  // Harakat, Quranic annotation marks (small high letters, waqf signs), superscript alef, etc.
  const MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u08D3-\u08FF]/g;
  const TATWEEL = /\u0640/g;
  const NON_LETTERS = /[^\u0621-\u064A]/g;

  const LETTER_FOLDS = [
    [/[\u0622\u0623\u0625\u0671\u0672\u0673\u0675]/g, '\u0627'], // آ أ إ ٱ ... -> ا
    [/[\u0649\u06CC\u06D2]/g, '\u064A'], // ى ی ے -> ي
    [/\u0626/g, '\u064A'], // ئ -> ي
    [/\u0624/g, '\u0648'], // ؤ -> و
    [/\u0621/g, ''], // standalone hamza dropped (ASR is inconsistent with it)
    [/\u0629/g, '\u0647'], // ة -> ه
    [/\u06A9/g, '\u0643'] // ک -> ك
  ];

  /** Strips diacritics/tatweel and folds letter variants. Returns letters only. */
  function normalizeWord(word) {
    let w = String(word || '').normalize('NFC').replace(MARKS, '').replace(TATWEEL, '');
    for (const [pattern, replacement] of LETTER_FOLDS) w = w.replace(pattern, replacement);
    return w.replace(NON_LETTERS, '');
  }

  /** Splits a text into normalised, non-empty words. */
  function tokenize(text) {
    return String(text || '')
      .split(/\s+/)
      .map(normalizeWord)
      .filter(Boolean);
  }

  /** True when a raw token carries at least one Arabic letter (filters waqf marks such as "ۖ" or "۞"). */
  function hasLetters(token) {
    return normalizeWord(token).length > 0;
  }

  /**
   * Orthographic skeleton: drops every alef after the first letter. Bridges Uthmani/Imla'i
   * spelling gaps that ASR output follows inconsistently (العلمين / العالمين, الصلوه / الصلاه).
   */
  function skeleton(normalized) {
    return normalized.length > 1 ? normalized[0] + normalized.slice(1).replace(/\u0627/g, '') : normalized;
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = new Array(b.length + 1);
    let cur = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j += 1) prev[j] = j;
    for (let i = 1; i <= a.length; i += 1) {
      cur[0] = i;
      for (let j = 1; j <= b.length; j += 1) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      [prev, cur] = [cur, prev];
    }
    return prev[b.length];
  }

  function similarity(a, b) {
    const longest = Math.max(a.length, b.length);
    return longest === 0 ? 1 : 1 - levenshtein(a, b) / longest;
  }

  /**
   * Strictness presets for deciding whether a heard word equals an expected word.
   *  - strict:   identical after normalisation (or identical skeleton).
   *  - balanced: also tolerates one ASR letter slip in long words.
   *  - lenient:  tolerates more ASR noise; real wrong-word mistakes may slip through.
   */
  const STRICTNESS = {
    strict: { minLength: Infinity, threshold: 1 },
    balanced: { minLength: 5, threshold: 0.8 },
    lenient: { minLength: 4, threshold: 0.7 }
  };

  /** Both arguments must already be normalised. */
  function wordsMatch(heard, expected, strictness = 'balanced') {
    if (!heard || !expected) return false;
    if (heard === expected) return true;
    if (expected.length >= 4 && skeleton(heard) === skeleton(expected)) return true;
    const rule = STRICTNESS[strictness] || STRICTNESS.balanced;
    if (expected.length < rule.minLength) return false;
    return similarity(skeleton(heard), skeleton(expected)) >= rule.threshold;
  }

  Bayan.Arabic = { normalizeWord, tokenize, hasLetters, skeleton, levenshtein, similarity, wordsMatch, STRICTNESS };

  if (typeof module !== 'undefined' && module.exports) module.exports = Bayan.Arabic;
})(typeof globalThis !== 'undefined' ? globalThis : self);
