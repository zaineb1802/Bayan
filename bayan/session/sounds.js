// Bayan — short synthesized cues (no audio files): error buzz and completion chime.
(function (root) {
  'use strict';

  const Bayan = (root.Bayan = root.Bayan || {});

  class Sounds {
    constructor({ enabled = true, volume = 0.6 } = {}) {
      this.enabled = enabled;
      this.volume = volume;
      this.ctx = null;
    }

    /** Create/resume the AudioContext; call from a user gesture when possible. */
    unlock() {
      if (!this.ctx) this.ctx = new AudioContext();
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    }

    tone(freq, start, duration, type = 'sine', gain = 1) {
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      const amp = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      amp.gain.setValueAtTime(0.0001, start);
      amp.gain.exponentialRampToValueAtTime(Math.max(0.0002, this.volume * gain * 0.5), start + 0.012);
      amp.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(amp).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration + 0.02);
    }

    /** ~240 ms low double buzz. Kept short: the microphone is muted while it plays. */
    error() {
      if (!this.enabled || this.volume <= 0) return;
      this.unlock();
      const t = this.ctx.currentTime + 0.01;
      this.tone(220, t, 0.1, 'triangle');
      this.tone(165, t + 0.12, 0.12, 'triangle');
    }

    success() {
      if (!this.enabled || this.volume <= 0) return;
      this.unlock();
      const t = this.ctx.currentTime + 0.01;
      [523.25, 659.25, 783.99].forEach((f, i) => this.tone(f, t + i * 0.11, 0.35, 'sine', 0.7));
    }
  }

  Bayan.Sounds = Sounds;
})(typeof globalThis !== 'undefined' ? globalThis : self);
