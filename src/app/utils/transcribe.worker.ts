// Spracherkennung mit einem Whisper-Modell direkt im Browser (transformers.js).
// Das Modell wird beim ersten Mal von Hugging Face geladen und im Browser-Cache
// behalten; die Aufnahme verlässt das Gerät nicht. Die ONNX-Laufzeit liegt unter
// /assets/vendor/onnxruntime, damit die Seiten-CSP keine fremden Skripte braucht.
import { env, pipeline, Tensor } from '@huggingface/transformers';

const MODELS: Record<string, string> = {
  tiny: 'onnx-community/whisper-tiny',
  base: 'onnx-community/whisper-base',
  small: 'onnx-community/whisper-small'
};

env.allowLocalModels = false;
env.useBrowserCache = true;
const onnx = env.backends.onnx as any;
if (onnx?.wasm) {
  const base = `${self.location.origin}/assets/vendor/onnxruntime/`;
  // Safari vor Version 26 braucht die klassische Variante ohne asyncify.
  const classic = /Version\/(1\d|2[0-5])[.\d]* .*Safari/.test(self.navigator.userAgent) && !(self.navigator as any).gpu;
  const suffix = classic ? '' : '.asyncify';
  onnx.wasm.wasmPaths = { mjs: `${base}ort-wasm-simd-threaded${suffix}.mjs`, wasm: `${base}ort-wasm-simd-threaded${suffix}.wasm` };
}

let loaded: { id: string; recognizer: any } | undefined;

async function recognizer(model: string, report: (progress: number | null) => void) {
  const id = MODELS[model] || MODELS['base'];
  if (loaded?.id === id) return loaded.recognizer;
  const files = new Map<string, { loaded: number; total: number }>();
  const created = await pipeline('automatic-speech-recognition', id, {
    device: 'wasm',
    dtype: 'q8',
    progress_callback: (event: any) => {
      if (event?.status !== 'progress' || !event.file || !event.total) return;
      files.set(event.file, { loaded: event.loaded, total: event.total });
      let loadedBytes = 0, totalBytes = 0;
      files.forEach(file => { loadedBytes += file.loaded; totalBytes += file.total; });
      report(totalBytes ? Math.min(99, Math.round(loadedBytes / totalBytes * 100)) : null);
    }
  } as any);
  loaded = { id, recognizer: created };
  return created;
}

// transformers.js nimmt ohne Angabe Englisch an. Whisper wählt die Sprache selbst über
// den ersten Decoder-Schritt: das wahrscheinlichste Sprach-Token der ersten 30 Sekunden.
async function detectLanguage(asr: any, audio: Float32Array): Promise<string | undefined> {
  try {
    const generation = asr.model.generation_config;
    const languageIds: Record<string, number> = generation?.lang_to_id || {};
    const features = await asr.processor(audio.subarray(0, 30 * 16000));
    const start = BigInt(generation.decoder_start_token_id);
    const output = await asr.model({ ...features, decoder_input_ids: new Tensor('int64', BigInt64Array.from([start]), [1, 1]) });
    const scores = output.logits.data as Float32Array;
    let best: string | undefined;
    let bestScore = -Infinity;
    for (const [token, id] of Object.entries(languageIds)) {
      if (scores[id] > bestScore) { bestScore = scores[id]; best = token; }
    }
    return best?.replace(/[<|>]/g, '');
  } catch {
    return undefined;
  }
}

addEventListener('message', async (event: MessageEvent) => {
  const { id, audio, model, language } = event.data as { id: number; audio: Float32Array; model: string; language: string };
  try {
    const asr = await recognizer(model, progress => postMessage({ id, type: 'progress', progress }));
    postMessage({ id, type: 'progress', progress: null });
    const options: Record<string, unknown> = { chunk_length_s: 30, stride_length_s: 5, task: 'transcribe' };
    const spoken = language || await detectLanguage(asr, audio);
    if (spoken) options['language'] = spoken;
    const result = await asr(audio, options);
    postMessage({ id, type: 'result', text: String(Array.isArray(result) ? result[0]?.text : result?.text || '').trim() });
  } catch (error: any) {
    postMessage({ id, type: 'error', message: String(error?.message || error) });
  }
});
