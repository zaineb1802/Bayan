// Bayan — energy-based voice activity detector with an adaptive noise floor.
// Feed 30 ms frames; it reports speech start/end with hysteresis. Pure logic (testable in Node).
(function (root) {
  'use strict';

  const Bayan = (root.Bayan = root.Bayan || {});

  function frameDb(frame) {
    let sum = 0;
    for (let i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i];
    return 10 * Math.log10(sum / frame.length + 1e-12);
  }

  class EnergyVad {
    constructor({ frameMs = 30, startMs = 90, hangoverMs = 500, marginDb = 12, minSpeechDb = -50, calibrationMs = 300 } = {}) {
      this.startFrames = Math.ceil(startMs / frameMs);
      this.hangoverFrames = Math.ceil(hangoverMs / frameMs);
      this.calibrationFrames = Math.ceil(calibrationMs / frameMs);
      this.marginDb = marginDb;
      this.minSpeechDb = minSpeechDb;
      this.floor = -65;
      this.frames = 0;
      this.voicedRun = 0;
      this.silentRun = 0;
      this.speaking = false;
    }

    get thresholdDb() {
      return Math.max(this.floor + this.marginDb, this.minSpeechDb);
    }

    /** @returns {{ db: number, voiced: boolean, speaking: boolean, event: 'start'|'end'|null }} */
    update(frame) {
      const db = frameDb(frame);
      this.frames += 1;
      if (this.frames <= this.calibrationFrames) {
        // Average the first frames as the initial floor; capped so speaking right away still works.
        this.floor += (Math.min(db, -35) - this.floor) / this.frames;
        return { db, voiced: false, speaking: false, event: null };
      }
      const voiced = db > this.thresholdDb;
      if (!voiced) {
        // Track the floor quickly downwards, slowly upwards.
        this.floor += (db - this.floor) * (db < this.floor ? 0.3 : 0.03);
      }
      let event = null;
      if (voiced) {
        this.voicedRun += 1;
        this.silentRun = 0;
        if (!this.speaking && this.voicedRun >= this.startFrames) {
          this.speaking = true;
          event = 'start';
        }
      } else {
        this.silentRun += 1;
        this.voicedRun = 0;
        if (this.speaking && this.silentRun >= this.hangoverFrames) {
          this.speaking = false;
          event = 'end';
        }
      }
      return { db, voiced, speaking: this.speaking, event };
    }
  }

  Bayan.EnergyVad = EnergyVad;
  Bayan.frameDb = frameDb;
  if (typeof module !== 'undefined' && module.exports) module.exports = { EnergyVad, frameDb };
})(typeof globalThis !== 'undefined' ? globalThis : self);
