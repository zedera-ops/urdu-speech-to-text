// Offline Whisper engine (Urdu only). Runs in a module Web Worker.
// Everything it needs (library + ONNX runtime) is bundled in ./lib, so no
// remote code is ever loaded. Only the model weights are downloaded once,
// then they are served from the browser's cache, fully offline.
import { pipeline, env } from './lib/transformers.js';

const LIB = new URL('./lib/', self.location.href).href;
env.allowLocalModels = false;          // weights come from the Hugging Face hub, then the cache
env.useBrowserCache = true;            // keep downloaded weights for offline use
env.useWasmCache = false;              // load the runtime from our own files (no blob: scripts)
env.backends.onnx.wasm.wasmPaths = {
  mjs: LIB + 'ort-wasm-simd-threaded.asyncify.mjs',
  wasm: LIB + 'ort-wasm-simd-threaded.asyncify.wasm',
};

let asr = null;
let loadedKey = '';
let lastReady = null;            // the 'ready' message for the loaded model
let current = { model: '', pref: 'auto', device: '' };

async function gpuInfo() {
  try {
    if (!self.navigator?.gpu) return null;
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    const i = adapter.info || {};
    const name = [i.vendor, i.architecture, i.description].filter(Boolean).join(' ').trim();
    return { f16: adapter.features.has('shader-f16'), name: name || 'unknown GPU', fallback: !!i.isFallbackAdapter };
  } catch { return null; }
}

// Which weight precision to download for each model and device.
function dtypeFor(model, device, f16) {
  const turbo = model.includes('large-v3-turbo');
  if (device === 'webgpu') {
    if (turbo) return f16
      ? { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' }
      : { encoder_model: 'q4', decoder_model_merged: 'q4' };
    return { encoder_model: f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' };
  }
  return { encoder_model: 'q8', decoder_model_merged: 'q8' };
}

function progress(p) {
  if (p.status === 'progress' || p.status === 'done' || p.status === 'initiate') {
    self.postMessage({ type: 'progress', file: p.file, loaded: p.loaded ?? 0, total: p.total ?? 0, status: p.status });
  }
}

async function load(model, pref) {
  const gpu = pref === 'cpu' ? null : await gpuInfo();
  const tries = gpu ? ['webgpu', 'wasm'] : ['wasm'];
  let lastErr;
  for (const device of tries) {
    const key = model + '|' + device;
    if (asr && loadedKey === key && lastReady) { self.postMessage(lastReady); return; }
    try {
      self.postMessage({ type: 'status', text: device === 'webgpu' ? 'Loading model on GPU…' : 'Loading model on CPU…' });
      if (asr) { try { await asr.dispose(); } catch {} asr = null; }
      asr = await pipeline('automatic-speech-recognition', model, {
        device,
        dtype: dtypeFor(model, device, gpu?.f16),
        progress_callback: progress,
      });
      // Warm up (first run compiles GPU shaders), then time one full pass.
      // Whisper always processes a 30 s window, so this is roughly the cost of every pass.
      const opts = { language: 'urdu', task: 'transcribe', max_new_tokens: 8 };
      await asr(new Float32Array(16000), opts);
      const t0 = performance.now();
      await asr(new Float32Array(16000), opts);
      const passMs = performance.now() - t0;
      loadedKey = key;
      const threads = env.backends.onnx?.wasm?.numThreads;
      current = { model, pref, device };
      self.postMessage(lastReady = { type: 'ready', device, model, passMs, gpuName: device === 'webgpu' ? gpu.name : '', f16: !!gpu?.f16,
        cpuThreads: device === 'wasm' ? (threads || (self.crossOriginIsolated ? navigator.hardwareConcurrency : 1)) : 0 });
      return;
    } catch (e) {
      lastErr = e;
      asr = null; loadedKey = '';
      self.postMessage({ type: 'status', text: device === 'webgpu' ? 'GPU not usable, switching to CPU…' : 'Loading failed' });
    }
  }
  throw lastErr;
}

async function run(data) {
  const t0 = performance.now();
  const out = await asr(data.audio, {
    language: 'urdu',          // always write Urdu
    task: 'transcribe',
    // Timestamp mode is how Whisper was trained on long windows; without it,
    // it often writes the first sentence and skips the rest.
    return_timestamps: true,
    // Cap the length so a rare repeat loop can't run for hundreds of tokens.
    max_new_tokens: Math.min(440, Math.ceil((data.seconds || 30) * 14) + 20),
  });
  return { text: (out?.text ?? '').trim(), ms: performance.now() - t0 };
}

// Handle one message at a time: a model switch never happens in the middle of a pass.
let chain = Promise.resolve();
self.onmessage = ({ data }) => { chain = chain.then(() => handle(data)); };

async function handle(data) {
  try {
    if (data.type === 'load') {
      await load(data.model, data.pref);
    } else if (data.type === 'run') {
      if (!asr) throw new Error('Model not loaded');
      const r = await run(data);
      self.postMessage({ type: 'result', id: data.id, ...r });
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: data.id, during: data.type, message: String(e?.message || e) });
  }
}
