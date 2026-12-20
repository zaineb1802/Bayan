// Bayan — AudioWorklet that down-mixes the microphone to mono, resamples to 16 kHz (box-filter
// decimation, enough anti-aliasing for speech) and posts 30 ms frames to the main thread.
const TARGET_RATE = 16000;
const FRAME = 480; // 30 ms at 16 kHz

class BayanRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET_RATE;
    this.acc = 0;
    this.accCount = 0;
    this.inputCount = 0;
    this.nextOutputAt = this.ratio;
    this.frame = new Float32Array(FRAME);
    this.frameLength = 0;
  }

  push(sample) {
    this.frame[this.frameLength] = sample;
    this.frameLength += 1;
    if (this.frameLength === FRAME) {
      this.port.postMessage(this.frame, [this.frame.buffer]);
      this.frame = new Float32Array(FRAME);
      this.frameLength = 0;
    }
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels || channels.length === 0) return true;
    const length = channels[0].length;
    for (let i = 0; i < length; i += 1) {
      let x = 0;
      for (let c = 0; c < channels.length; c += 1) x += channels[c][i];
      x /= channels.length;
      if (this.ratio === 1) {
        this.push(x);
        continue;
      }
      this.acc += x;
      this.accCount += 1;
      this.inputCount += 1;
      if (this.inputCount >= this.nextOutputAt) {
        this.push(this.acc / this.accCount);
        this.acc = 0;
        this.accCount = 0;
        this.nextOutputAt += this.ratio;
      }
    }
    return true;
  }
}

registerProcessor('bayan-recorder', BayanRecorder);
