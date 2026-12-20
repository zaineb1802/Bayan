// Bayan — StreamCommitter: turns repeated Whisper hypotheses of a growing utterance into a
// stream of stable words (LocalAgreement-2, as in whisper_streaming): a word is committed once
// two consecutive hypotheses agree on it and it is not the last word still being spoken.
// On the final hypothesis (VAD detected the end of the utterance) everything left is committed.
//
// Each committed word carries timing bounds for latency measurement (all Date.now() ms):
//   heardBy:    audio end of the first hypothesis that contained the word -> the word had
//               (mostly) been spoken by then.
//   notBefore:  audio end of the last hypothesis that did not contain it -> the word was not
//               finished before then.
(function (root) {
  'use strict';

  const Bayan = (root.Bayan = root.Bayan || {});

  /** Number of leading hypothesis words that correspond to the already committed words. */
  function committedPrefixLength(committed, hyp) {
    if (!committed.length) return 0;
    const n = committed.length;
    const m = hyp.length;
    let prev = Array.from({ length: m + 1 }, (_, j) => j);
    for (let i = 1; i <= n; i += 1) {
      const cur = [i];
      for (let j = 1; j <= m; j += 1) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (committed[i - 1] === hyp[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    // Best end position for the committed prefix; ties go to the length closest to n.
    let best = 0;
    for (let j = 1; j <= m; j += 1) {
      if (prev[j] < prev[best] || (prev[j] === prev[best] && Math.abs(j - n) < Math.abs(best - n))) best = j;
    }
    return best;
  }

  class StreamCommitter {
    constructor() {
      this.reset();
    }

    reset() {
      this.committed = [];
      this.prevRest = [];
      this.firstSeen = [];
      this.lastAudioEnd = null;
    }

    /**
     * @param {string[]} hyp       normalised words of the latest hypothesis for the utterance
     * @param {number}   audioEnd  wall-clock time of the end of the decoded audio
     * @param {boolean}  isFinal   the utterance ended (VAD silence) – commit everything
     * @param {number}   utteranceStart wall-clock start of the utterance audio
     * @returns {{ committed: object[], tentative: object[] }}  both as { word, heardBy, notBefore }
     */
    update(hyp, audioEnd, isFinal, utteranceStart = audioEnd) {
      const rest = hyp.slice(committedPrefixLength(this.committed, hyp));
      const missingSince = this.lastAudioEnd ?? utteranceStart;
      const firstSeen = rest.map((word, i) =>
        this.prevRest[i] === word && this.firstSeen[i] ? this.firstSeen[i] : { heardBy: audioEnd, notBefore: missingSince }
      );

      let count = 0;
      if (isFinal) {
        count = rest.length;
      } else {
        while (count < rest.length - 1 && count < this.prevRest.length && this.prevRest[count] === rest[count]) count += 1;
      }

      const committed = rest.slice(0, count).map((word, i) => ({ word, ...firstSeen[i] }));
      this.committed.push(...rest.slice(0, count));
      this.prevRest = rest.slice(count);
      this.firstSeen = firstSeen.slice(count);
      this.lastAudioEnd = audioEnd;
      const tentative = isFinal ? [] : this.prevRest.map((word, i) => ({ word, ...this.firstSeen[i] }));
      if (isFinal) this.reset();
      return { committed, tentative };
    }
  }

  Bayan.StreamCommitter = StreamCommitter;
  Bayan.committedPrefixLength = committedPrefixLength;
  if (typeof module !== 'undefined' && module.exports) module.exports = { StreamCommitter, committedPrefixLength };
})(typeof globalThis !== 'undefined' ? globalThis : self);
