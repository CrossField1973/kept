// Transkription während der Aufnahme: Der Ton wird mitgeschnitten, an Sprechpausen in
// Stücke geteilt und Stück für Stück transkribiert. Nach "Beenden" fehlt nur noch das
// letzte Stück. Die Aufnahme selbst (MediaRecorder) bleibt davon unberührt.

export const WHISPER_RATE = 16000;

export interface SegmenterOptions {
  minSeconds: number;      // frühestens nach so vielen Sekunden an einer Pause schneiden
  maxSeconds: number;      // spätestens hier hart schneiden
  silenceSeconds: number;  // so lange muss die Pause dauern
  minVoiceRms: number;     // darunter gilt ein Block als Stille
}

export const DEFAULT_SEGMENTER_OPTIONS: SegmenterOptions = { minSeconds: 7, maxSeconds: 24, silenceSeconds: 0.5, minVoiceRms: 0.01 };

export interface Segment { samples: Float32Array; voiced: boolean }

function rms(frame: Float32Array) {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / Math.max(1, frame.length));
}

export function downsampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  if (inputRate === WHISPER_RATE) return input;
  const ratio = inputRate / WHISPER_RATE;
  const length = Math.floor(input.length / ratio);
  const output = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    output[i] = sum / (end - start);
  }
  return output;
}

export function encodeWav16k(samples: Float32Array): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, WHISPER_RATE, true); view.setUint32(28, WHISPER_RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/** Teilt einen 16-kHz-Mono-Strom an Sprechpausen in Stücke. */
export class SpeechSegmenter {
  private chunks: Float32Array[] = [];
  private length = 0;
  private silent = 0;
  private peak = 0;
  private voiced = false;

  private readonly options: SegmenterOptions;

  constructor(options: SegmenterOptions = DEFAULT_SEGMENTER_OPTIONS) {
    this.options = options;
  }

  push(frame: Float32Array): Segment[] {
    const level = rms(frame);
    this.peak = Math.max(level, this.peak * 0.995);
    const quiet = level < Math.max(this.options.minVoiceRms, this.peak * 0.1);
    if (!quiet) this.voiced = true;
    this.chunks.push(frame);
    this.length += frame.length;
    this.silent = quiet ? this.silent + frame.length : 0;
    const seconds = this.length / WHISPER_RATE;
    const cut = seconds >= this.options.maxSeconds
      || (seconds >= this.options.minSeconds && this.silent / WHISPER_RATE >= this.options.silenceSeconds);
    return cut ? [this.take()] : [];
  }

  /** Der Rest am Ende der Aufnahme (zu kurze Reste werden verworfen). */
  flush(): Segment[] {
    const segment = this.take();
    return segment.samples.length >= WHISPER_RATE * 0.6 ? [segment] : [];
  }

  private take(): Segment {
    const samples = new Float32Array(this.length);
    let offset = 0;
    for (const chunk of this.chunks) { samples.set(chunk, offset); offset += chunk.length; }
    const segment = { samples, voiced: this.voiced };
    this.chunks = []; this.length = 0; this.silent = 0; this.voiced = false;
    return segment;
  }
}

export interface LiveTranscriptionOptions {
  stream: MediaStream;
  transcribe: (wav: File) => Promise<string>;
  onText: (text: string) => void;
  onError: (error: unknown) => void;
}

/** Schneidet den Mikrofon-Strom mit und transkribiert fertige Stücke nacheinander. */
export class LiveTranscription {
  private context?: AudioContext;
  private node?: ScriptProcessorNode;
  private source?: MediaStreamAudioSourceNode;
  private readonly segmenter = new SpeechSegmenter();
  private queue: Promise<void> = Promise.resolve();
  private active = false;
  private count = 0;

  private readonly options: LiveTranscriptionOptions;

  constructor(options: LiveTranscriptionOptions) {
    this.options = options;
  }

  start() {
    const context = new AudioContext();
    this.context = context;
    this.source = context.createMediaStreamSource(this.options.stream);
    // ScriptProcessor ist veraltet, läuft aber überall ohne zusätzliche Moduldatei (CSP: nur eigene Skripte).
    this.node = context.createScriptProcessor(4096, 1, 1);
    this.node.onaudioprocess = event => {
      if (!this.active) return;
      const frame = downsampleTo16k(new Float32Array(event.inputBuffer.getChannelData(0)), context.sampleRate);
      for (const segment of this.segmenter.push(frame)) this.enqueue(segment);
    };
    this.source.connect(this.node);
    this.node.connect(context.destination);
    this.active = true;
  }

  /** Beendet den Mitschnitt, schickt den Rest ab und wartet, bis alle Stücke fertig sind. */
  async finish() {
    if (this.active) {
      this.active = false;
      for (const segment of this.segmenter.flush()) this.enqueue(segment);
    }
    this.release();
    await this.queue;
  }

  cancel() {
    this.active = false;
    this.release();
    this.queue = Promise.resolve();
  }

  private enqueue(segment: Segment) {
    // Stille und Rauschen nicht an Whisper schicken (erzeugt erfundene Sätze wie "Vielen Dank.").
    if (!segment.voiced) return;
    const file = new File([encodeWav16k(segment.samples)], `segment-${++this.count}.wav`, { type: 'audio/wav' });
    this.queue = this.queue.then(async () => {
      try {
        const text = (await this.options.transcribe(file)).trim();
        if (text) this.options.onText(text);
      } catch (error) {
        this.options.onError(error);
      }
    });
  }

  private release() {
    try { this.node?.disconnect(); this.source?.disconnect(); } catch {}
    this.node = undefined;
    this.source = undefined;
    void this.context?.close().catch(() => {});
    this.context = undefined;
  }
}
