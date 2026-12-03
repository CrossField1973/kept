import { Injectable } from '@angular/core';

export type LocalWhisperModel = 'tiny' | 'base' | 'small';

// Erkennt Sprache mit einem Whisper-Modell auf diesem Gerät (siehe transcribe.worker.ts).
@Injectable({ providedIn: 'root' })
export class LocalTranscriptionService {
  private worker?: Worker;
  private nextId = 1;
  private readonly pending = new Map<number, {
    resolve: (text: string) => void;
    reject: (error: Error) => void;
    onProgress?: (progress: number | null) => void;
  }>();

  isSupported() {
    return typeof Worker !== 'undefined' && typeof AudioContext !== 'undefined' && typeof WebAssembly !== 'undefined';
  }

  async transcribe(file: Blob, model: LocalWhisperModel, language: string, onProgress?: (progress: number | null) => void): Promise<string> {
    if (!this.isSupported()) throw new Error('This browser cannot run the speech model.');
    const audio = await this.decode(file);
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return await new Promise<string>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, onProgress });
      worker.postMessage({ id, audio, model, language }, [audio.buffer]);
    });
  }

  // Whisper erwartet 16-kHz-Mono-Samples.
  private async decode(file: Blob): Promise<Float32Array> {
    const context = new AudioContext({ sampleRate: 16000 });
    try {
      const decoded = await context.decodeAudioData(await file.arrayBuffer());
      if (decoded.numberOfChannels === 1) return decoded.getChannelData(0).slice();
      const mono = new Float32Array(decoded.length);
      for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
        const data = decoded.getChannelData(channel);
        for (let i = 0; i < mono.length; i++) mono[i] += data[i] / decoded.numberOfChannels;
      }
      return mono;
    } finally {
      void context.close();
    }
  }

  private ensureWorker() {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('../utils/transcribe.worker', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent) => {
      const message = event.data as { id: number; type: string; text?: string; message?: string; progress?: number | null };
      const request = this.pending.get(message.id);
      if (!request) return;
      if (message.type === 'progress') { request.onProgress?.(message.progress ?? null); return; }
      this.pending.delete(message.id);
      if (message.type === 'result') request.resolve(message.text || '');
      else request.reject(new Error(message.message || 'Speech recognition failed.'));
    };
    worker.onerror = () => {
      this.pending.forEach(request => request.reject(new Error('Speech recognition failed.')));
      this.pending.clear();
      worker.terminate();
      this.worker = undefined;
    };
    this.worker = worker;
    return worker;
  }
}
