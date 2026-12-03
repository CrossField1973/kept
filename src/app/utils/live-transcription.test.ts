import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SpeechSegmenter, WHISPER_RATE, downsampleTo16k, encodeWav16k } from './live-transcription.ts';

const frame = (seconds: number, level: number) => new Float32Array(Math.round(seconds * WHISPER_RATE)).fill(level);
const feed = (segmenter: SpeechSegmenter, parts: Array<[number, number]>) => {
  const cuts: ReturnType<SpeechSegmenter['push']> = [];
  for (const [seconds, level] of parts) {
    for (let t = 0; t < seconds; t += 0.1) cuts.push(...segmenter.push(frame(Math.min(0.1, seconds - t), level)));
  }
  return cuts;
};

test('schneidet erst nach der Mindestlänge an einer Pause', () => {
  const segmenter = new SpeechSegmenter();
  // 5 s Sprache, 1 s Pause: noch zu kurz für einen Schnitt; weitere 5 s Sprache und Pause: Schnitt.
  assert.equal(feed(segmenter, [[5, 0.2], [1, 0]]).length, 0);
  const cuts = feed(segmenter, [[5, 0.2], [1, 0]]);
  assert.equal(cuts.length, 1);
  assert.ok(cuts[0].voiced);
  assert.ok(cuts[0].samples.length / WHISPER_RATE >= 11);
});

test('schneidet spätestens nach der Höchstlänge', () => {
  const cuts = feed(new SpeechSegmenter(), [[30, 0.2]]);
  assert.equal(cuts.length, 1);
  assert.ok(Math.abs(cuts[0].samples.length / WHISPER_RATE - 24) < 0.2);
});

test('Stille wird als ohne Sprache markiert', () => {
  const cuts = feed(new SpeechSegmenter(), [[8, 0.001]]);
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0].voiced, false);
});

test('der Rest am Ende wird abgegeben, zu kurze Reste nicht', () => {
  const longRest = new SpeechSegmenter();
  feed(longRest, [[3, 0.2]]);
  assert.equal(longRest.flush().length, 1);
  const shortRest = new SpeechSegmenter();
  feed(shortRest, [[0.3, 0.2]]);
  assert.equal(shortRest.flush().length, 0);
});

test('Umrechnung auf 16 kHz und WAV-Kopf', () => {
  const converted = downsampleTo16k(new Float32Array(48000).fill(0.5), 48000);
  assert.equal(converted.length, 16000);
  assert.ok(Math.abs(converted[100] - 0.5) < 1e-6);
  const wav = encodeWav16k(new Float32Array(160));
  assert.equal(wav.size, 44 + 320);
  assert.equal(wav.type, 'audio/wav');
});
