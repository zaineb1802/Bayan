// Bayan — RecitationTracker: walks the expected word sequence of a chapter as recognised
// words arrive, and decides correct / mistake / reveal. Pure logic, no DOM or chrome APIs.
(function (root) {
  'use strict';

  const Bayan = (root.Bayan = root.Bayan || {});
  const Arabic = Bayan.Arabic || (typeof require === 'function' ? require('./arabic.js') : null);

  // Words a reciter may say before/around the recitation that are never mistakes on their own:
  // isti'adha and basmala.
  const PREAMBLE = new Set(Arabic.tokenize('اعوذ بالله من الشيطان الرجيم بسم الله الرحمن الرحيم'));
  // An expected word this short (after normalisation) that ASR dropped is forgiven rather than
  // counted as a skip: Whisper regularly swallows short particles such as "لا", "ما", "من".
  const FORGIVABLE_SKIP_LENGTH = 2;
  const REPEAT_WINDOW = 12;

  class RecitationTracker {
    /**
     * @param {object} chapter   record from quran-text.js ({ ayahs: [{ n, words: [{ t, m }] }] })
     * @param {object} options   { attemptsPerWord, strictness, givenVerses, input }
     *   input: 'speech' (default) or 'typing'. Typed words are exact, so the allowances for
     *   speech-recognition errors (repeats ignored, dropped short words forgiven) are switched off.
     */
    constructor(chapter, { attemptsPerWord = 3, strictness = 'balanced', givenVerses = 1, input = 'speech' } = {}) {
      this.attemptsPerWord = Math.max(1, attemptsPerWord);
      this.strictness = strictness;
      this.typing = input === 'typing';
      this.units = [];
      this.verseStart = [];
      for (const ayah of chapter.ayahs) {
        this.verseStart.push(this.units.length);
        ayah.words.forEach((word, index) => {
          const parts = word.m.map(Arabic.normalizeWord).filter(Boolean);
          const forms = new Set([parts.join(''), Arabic.normalizeWord(word.t)].filter(Boolean));
          this.units.push({
            id: this.units.length,
            verse: ayah.n,
            index,
            text: word.t,
            parts,
            forms: [...forms],
            status: 'hidden',
            failures: 0
          });
        });
      }
      const given = Math.min(Math.max(0, givenVerses), chapter.ayahs.length);
      this.startPos = given < chapter.ayahs.length ? this.verseStart[given] : this.units.length;
      for (let i = 0; i < this.startPos; i += 1) this.units[i].status = 'given';
      this.pos = this.startPos;
      this.partPos = 0;
    }

    get done() {
      return this.pos >= this.units.length;
    }

    get current() {
      return this.units[this.pos] || null;
    }

    /** Whole-unit match (ignores multi-part progress). */
    unitMatches(unit, word) {
      return Boolean(unit) && unit.forms.some((form) => Arabic.wordsMatch(word, form, this.strictness));
    }

    /** Index of the first unit of the verse before the one at `pos`. */
    repeatWindowStart() {
      const verseIdx = this.verseIndexOf(this.pos);
      const prevVerseStart = this.verseStart[Math.max(0, verseIdx - 1)];
      return Math.max(0, Math.min(prevVerseStart, this.pos - REPEAT_WINDOW));
    }

    verseIndexOf(pos) {
      let idx = 0;
      for (let v = 0; v < this.verseStart.length; v += 1) if (this.verseStart[v] <= pos) idx = v;
      return idx;
    }

    /** Whole unit or, for multi-part units, any single part. */
    pieceMatches(unit, word, partLimit = unit.parts.length) {
      if (this.unitMatches(unit, word) && partLimit === unit.parts.length) return true;
      return unit.parts.length > 1 && unit.parts.slice(0, partLimit).some((p) => Arabic.wordsMatch(word, p, this.strictness));
    }

    isRepeat(word) {
      for (let i = this.repeatWindowStart(); i < this.pos; i += 1) {
        if (this.pieceMatches(this.units[i], word)) return true;
      }
      return this.partPos > 0 && this.pieceMatches(this.current, word, this.partPos);
    }

    accept(unit, events, status = 'correct') {
      unit.status = status;
      events.push({ type: status, unit: unit.id });
      this.pos += 1;
      this.partPos = 0;
    }

    /**
     * Consumes recognised (normalised) words in order. Stops at the first mistake, because
     * anything heard after it was spoken before the reciter could hear the error sound.
     * With `penalize: false` (optimistic use on tentative words) it stops at the first word that
     * does not fit instead of counting a mistake.
     * @returns {{ events: object[], consumed: number, halted: boolean, outcomes: string[] }}
     *          outcomes[i] is what word i did: correct | part | glued | split | repeat | forgiven | mistake
     */
    feed(words, { penalize = true } = {}) {
      const events = [];
      const outcomes = [];
      let i = 0;
      while (i < words.length && !this.done) {
        const word = words[i];
        const next = words[i + 1];
        const unit = this.current;
        const following = this.units[this.pos + 1];

        // 1. Multi-part unit (Uthmani "يَٰٓأَيُّهَا" heard as "يا" + "أيها").
        if (unit.parts.length > 1 && Arabic.wordsMatch(word, unit.parts[this.partPos], this.strictness)) {
          this.partPos += 1;
          if (this.partPos === unit.parts.length) this.accept(unit, events);
          outcomes.push('part');
          i += 1;
          continue;
        }
        // 2. Expected word.
        if (this.partPos === 0 && this.unitMatches(unit, word)) {
          this.accept(unit, events);
          outcomes.push('correct');
          i += 1;
          continue;
        }
        // 3. ASR glued two expected words together.
        if (this.partPos === 0 && following && unit.forms.some((a) => following.forms.some((b) => Arabic.wordsMatch(word, a + b, this.strictness)))) {
          this.accept(unit, events);
          this.accept(following, events);
          outcomes.push('glued');
          i += 1;
          continue;
        }
        // 4. ASR split the expected word in two.
        if (this.partPos === 0 && next && this.unitMatches(unit, word + next)) {
          this.accept(unit, events);
          outcomes.push('split', 'split');
          i += 2;
          continue;
        }
        // 5. Reciter went back to repeat earlier words, or opened with isti'adha/basmala (only before
        //    the first recited word: "من" and "الله" are ordinary Quran words later on).
        const atStart = this.pos === this.startPos && this.partPos === 0;
        if ((!this.typing && this.isRepeat(word)) || (atStart && PREAMBLE.has(word))) {
          outcomes.push('repeat');
          i += 1;
          continue;
        }
        // 6. ASR dropped a very short expected word: forgive it and match the next one.
        if (!this.typing && this.partPos === 0 && following && unit.parts.join('').length <= FORGIVABLE_SKIP_LENGTH && this.unitMatches(following, word)) {
          this.accept(unit, events, 'forgiven');
          this.accept(following, events);
          outcomes.push('forgiven');
          i += 1;
          continue;
        }
        if (!penalize) return { events, consumed: i, halted: false, outcomes };
        // 7. Mistake on the expected word.
        unit.failures += 1;
        outcomes.push('mistake');
        events.push({ type: 'mistake', unit: unit.id, failures: unit.failures, heard: word });
        if (unit.failures >= this.attemptsPerWord) this.accept(unit, events, 'revealed');
        if (this.done) events.push({ type: 'complete' });
        return { events, consumed: i + 1, halted: true, outcomes };
      }
      if (this.done && !events.some((e) => e.type === 'complete')) events.push({ type: 'complete' });
      return { events, consumed: i, halted: false, outcomes };
    }

    /** True when `word` is exactly (strict rules) the next expected word. Used for half-heard words. */
    isExactNext(word) {
      const unit = this.current;
      if (!unit) return false;
      if (unit.parts.length > 1) return Arabic.wordsMatch(word, unit.parts[this.partPos], 'strict');
      return this.partPos === 0 && unit.forms.some((form) => Arabic.wordsMatch(word, form, 'strict'));
    }

    /** How many expected units the tentative (not yet committed) words would match. No state change. */
    preview(words) {
      let pos = this.pos;
      let count = 0;
      for (const word of words) {
        const unit = this.units[pos];
        if (!unit || !this.unitMatches(unit, word)) break;
        pos += 1;
        count += 1;
      }
      return count;
    }

    /** User asked for a hint: reveal the expected word (counts as a revealed word). */
    revealCurrent() {
      if (this.done) return [];
      const events = [];
      this.accept(this.current, events, 'revealed');
      if (this.done) events.push({ type: 'complete' });
      return events;
    }

    summary() {
      const recited = this.units.slice(this.startPos, this.pos);
      return {
        totalWords: this.units.length - this.startPos,
        wordsReached: recited.length,
        correct: recited.filter((u) => u.status === 'correct' && u.failures === 0).length,
        mistakes: this.units.reduce((sum, u) => sum + u.failures, 0),
        revealed: recited.filter((u) => u.status === 'revealed').length,
        forgiven: recited.filter((u) => u.status === 'forgiven').length,
        completed: this.done
      };
    }
  }

  Bayan.RecitationTracker = RecitationTracker;
  if (typeof module !== 'undefined' && module.exports) module.exports = RecitationTracker;
})(typeof globalThis !== 'undefined' ? globalThis : self);
