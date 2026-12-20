import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../bayan/shared/arabic.js');
require('../bayan/shared/quran-text.js');
require('../bayan/shared/config.js');
const { EnergyVad } = require('../bayan/shared/vad.js');
require('../bayan/shared/stream-commit.js');
require('../bayan/asr/asr-engine.js');
const { cleanWords } = globalThis.Bayan.AsrEngine;

const frame = (amplitude, freq = 220) =>
  Float32Array.from({ length: 480 }, (_, i) => amplitude * Math.sin((2 * Math.PI * freq * i) / 16000) + (Math.random() - 0.5) * 0.001);

test('VAD: detects speech start after ~90 ms and end after the hangover', () => {
  const vad = new EnergyVad({ hangoverMs: 500 });
  const events = [];
  const feed = (amp, n) => {
    for (let i = 0; i < n; i += 1) {
      const r = vad.update(frame(amp));
      if (r.event) events.push([r.event, vad.frames]);
    }
  };
  feed(0.001, 20); // calibration + room noise
  feed(0.2, 30); // ~0.9 s of "speech"
  feed(0.001, 10); // 300 ms pause: below hangover, still one utterance
  feed(0.2, 10);
  feed(0.001, 25); // 750 ms silence: utterance ends
  assert.deepEqual(events.map((e) => e[0]), ['start', 'end']);
  assert.equal(events[0][1], 23); // 3 voiced frames after 20 silent ones
});

test('VAD: noise floor adapts to a louder room', () => {
  const vad = new EnergyVad();
  for (let i = 0; i < 200; i += 1) vad.update(frame(0.01)); // steady fan noise ~ -43 dBFS
  assert.equal(vad.speaking, false);
  let started = false;
  for (let i = 0; i < 10; i += 1) started = vad.update(frame(0.3)).event === 'start' || started;
  assert.ok(started);
});

test('cleanWords drops Whisper hallucinations and loops but keeps real repeats', () => {
  assert.deepEqual(cleanWords('كلا كلا كلا كلا'), ['كلا', 'كلا']);
  assert.deepEqual(cleanWords('دكا دكا'), ['دكا', 'دكا']);
  assert.deepEqual(cleanWords('ترجمة نانسي قنقر'), []);
  assert.deepEqual(cleanWords('قُلْ هُوَ اللَّهُ أَحَدٌ.'), ['قل', 'هو', 'الله', 'احد']);
});

test('looksBroken flags empty and garbled (non-Arabic) GPU output only', () => {
  const { looksBroken } = globalThis.Bayan.AsrEngine;
  const check = (text) => looksBroken(text, cleanWords(text));
  assert.equal(check(''), true);
  assert.equal(check(' SOL senses connot cassette 맛이 świe choir ج leather'), true);
  assert.equal(check('اللَّهُ الصَّمَدُ'), false);
  assert.equal(check('قل هو الله احد (1)'), false);
});
