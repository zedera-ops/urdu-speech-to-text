// Urdu Speech to Text: UI, audio capture and live segmentation.
// Shared by the Chrome extension and the installable web app.
const IS_EXT = !!(globalThis.chrome && chrome.runtime && chrome.runtime.id);
const CAN_SCREEN = !!navigator.mediaDevices?.getDisplayMedia && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
document.body.classList.toggle('is-ext', IS_EXT);
document.body.classList.toggle('is-desk', CAN_SCREEN);

const MODELS = [
  { id: 'onnx-community/whisper-tiny', name: 'Tiny', size: '≈ 40–80 MB', note: 'fastest, rough Urdu' },
  { id: 'onnx-community/whisper-base', name: 'Base', size: '≈ 80–150 MB', note: 'fast, phones' },
  { id: 'onnx-community/whisper-small', name: 'Small', size: '≈ 250–600 MB', note: 'recommended' },
  { id: 'onnx-community/whisper-large-v3-turbo', name: 'Large v3 Turbo', size: '≈ 0.6–1.1 GB', note: 'most accurate, strong GPU' },
];
const GOOGLE = 'google';
const HAS_GOOGLE = !!(window.SpeechRecognition || window.webkitSpeechRecognition);
if (HAS_GOOGLE) MODELS.unshift({ id: GOOGLE, name: 'Google (online, Chrome)', size: 'no download', note: 'best Urdu, mic only, needs internet' });
const DEFAULT_MODEL = HAS_GOOGLE ? GOOGLE : 'onnx-community/whisper-small';
const isGoogle = () => modelSel.value === GOOGLE;
const SR = 16000;
const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

// ---------- UI setup ----------
const modelSel = $('model'), engineSel = $('engine'), out = $('out');
modelSel.innerHTML = MODELS.map(m => `<option value="${m.id}">${m.name}: ${m.note} (${m.size})</option>`).join('');
modelSel.value = store.get('model2', DEFAULT_MODEL);   // new key: everyone starts on the new default once
if (!modelSel.value) modelSel.value = DEFAULT_MODEL;
engineSel.value = store.get('engine', 'auto');
out.value = store.get('transcript', '');
out.addEventListener('input', () => store.set('transcript', out.value));

function setStatus(t) { $('status').textContent = t; }
function setHint(t) { $('hint').textContent = t || ''; }

// ---------- Worker / model ----------
// The engine runs in a worker. After a GPU crash, or when switching models, the
// worker is replaced by a fresh one: a crashed GPU device can't be reused, and a
// fresh worker frees all GPU memory from the previous model.
let worker = null;
let inflight = null;     // the pass running now: { id, copy } so it can be redone
let gpuFailures = 0, forceCpu = false;
const GPU_ERR = /OrtRun|mapAsync|GPUBuffer|webgpu|device (was )?lost|out of memory/i;
function freshWorker() {
  if (worker) worker.terminate();
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = onWorkerMessage;
  // a pass that was cut off goes back to the front of the queue
  if (inflight) {
    const { id, copy } = inflight; inflight = null; busy = false;
    const cb = callbacks.get(id); callbacks.delete(id);
    if (cb && copy) jobs.unshift({ audio: copy, opts: { live: true, retry: true }, resolve: (r) => cb(null, r.text, r.ms), reject: (e) => cb(e) });
  }
}
let ready = false, device = '', loading = false;
let files = {};
let jobs = [];           // segments waiting for transcription
let busy = false, nextId = 1;
const callbacks = new Map();

function loadModel() {
  if (isGoogle()) return;   // Google mode needs no download
  ready = false; loading = true; files = {};
  freshWorker();
  const m = MODELS.find(x => x.id === modelSel.value);
  setStatus(`Preparing ${m.name} model… (first time downloads ${m.size}, then works offline)`);
  worker.postMessage({ type: 'load', model: modelSel.value, pref: forceCpu ? 'cpu' : engineSel.value });
  updateButtons();
}

function showProgress() {
  let loaded = 0, total = 0;
  for (const f of Object.values(files)) { loaded += f.loaded; total += f.total; }
  const bar = $('bar');
  if (!total) { if (!improving) bar.hidden = true; return; }
  bar.hidden = false;
  const pct = Math.min(100, loaded / total * 100);
  $('barfill').style.width = pct.toFixed(1) + '%';
  $('bartext').textContent = `Downloading model: ${(loaded / 1e6).toFixed(0)} of ${(total / 1e6).toFixed(0)} MB (${pct.toFixed(0)}%)`;
}

function gpuCrashed(message) {
  if (device !== 'webgpu' && !(loading && engineSel.value !== 'cpu' && !forceCpu)) return false;
  if (!GPU_ERR.test(message)) return false;
  gpuFailures++;
  if (gpuFailures >= 2) forceCpu = true;
  setHint(forceCpu
    ? 'The GPU crashed again, so the app switched to the CPU. Nothing was lost. Choose a smaller model (Small or Base) to use the GPU again.'
    : 'The GPU had a problem. Restarting the engine; nothing was lost…');
  loadModel();
  return true;
}

function onWorkerMessage({ data }) {
  if (data.type === 'progress') {
    if (data.total) { files[data.file] = { loaded: data.status === 'done' ? data.total : data.loaded, total: data.total }; showProgress(); }
  } else if (data.type === 'status') {
    setStatus(data.text);
  } else if (data.type === 'notice') {
    setTimeout(() => setHint(data.text), 50);
  } else if (data.type === 'ready') {
    ready = true; loading = false; device = data.device;
    if (!improving) $('bar').hidden = true;
    const m = MODELS.find(x => x.id === data.model);
    passSec = data.passMs / 1000;
    stats.audio = 0; stats.ms = 0; stats.passes = 0;
    const eng = device === 'webgpu' ? `GPU (${data.gpuName}${data.f16 ? ', fp16' : ''})` : `CPU (${data.cpuThreads} thread${data.cpuThreads === 1 ? '' : 's'})`;
    setStatus(`Ready: ${m?.name ?? ''} on ${eng}. Speed test: ${passSec.toFixed(1)} s per pass. Works offline.`);
    if (passSec > 4) {
      const better = data.model.includes('turbo') ? 'Small' : 'Base';
      setHint(`This model is slow on this device (${passSec.toFixed(1)} s per pass), so live text will lag by about ${Math.round(liveWindow().min + passSec * 2)} s or more. For live listening try ${better}; keep this one for audio files.`);
    } else if (!gpuFailures) setHint('');
    try { navigator.storage?.persist?.(); } catch {}
    store.set('have:' + data.model, '1');
    updateButtons(); pump();
  } else if (data.type === 'result') {
    if (inflight?.id === data.id) inflight = null;
    const cb = callbacks.get(data.id); callbacks.delete(data.id);
    busy = false; cb?.(null, data.text, data.ms); pump(); if (!jobs.length && !busy) onIdle();
  } else if (data.type === 'error') {
    if (GPU_ERR.test(data.message) && gpuCrashed(data.message)) return;
    if (data.during === 'load') {
      loading = false; if (!improving) $('bar').hidden = true;
      const offline = !navigator.onLine ? ' You are offline, and this model has not been downloaded yet.' : '';
      setStatus('Could not load the model.' + offline + ' ' + data.message);
      updateButtons();
    } else {
      if (inflight?.id === data.id) inflight = null;
      const cb = callbacks.get(data.id); callbacks.delete(data.id);
      busy = false; cb?.(new Error(data.message)); pump(); if (!jobs.length && !busy) onIdle();
    }
  }
}

function transcribe(audio, opts = {}) {
  return new Promise((resolve, reject) => {
    jobs.push({ audio, opts, resolve, reject });
    pump();
  });
}
const stats = { audio: 0, ms: 0, passes: 0 };
let passSec = 1;
// Every Whisper pass costs about the same whatever the clip length (it pads to 30 s),
// so slower devices get longer live chunks: fewer passes, and it keeps up.
function liveWindow() {
  const min = Math.min(20, Math.max(3, Math.ceil(passSec * 1.3)));
  return { min, max: Math.min(28, Math.max(12, min * 2)) };
}
function backlogSec() { return jobs.reduce((n, j) => n + j.audio.length / SR, 0) + (busy || 0); }
function quietestCut(a) {
  // index of the quietest 100 ms in the middle half of the clip
  let best = a.length >> 1, lo = Infinity;
  for (let i = Math.floor(a.length * 0.25 / F) * F; i < a.length * 0.75; i += F) {
    let s = 0; for (let k = i; k < i + F; k++) s += a[k] * a[k];
    if (s < lo) { lo = s; best = i; }
  }
  return best;
}
function pump() {
  updateBacklog();
  if (busy || !ready || !jobs.length) return;
  // If live parts have piled up, join them (up to 20 s) into one pass: Whisper
  // costs about the same for 3 s or 28 s of audio, so this catches up fast.
  const group = [jobs.shift()];
  if (group[0].opts.live) {
    let len = group[0].audio.length;
    while (jobs[0]?.opts.live && !jobs[0].opts.retry && len + jobs[0].audio.length <= 28 * SR) { len += jobs[0].audio.length; group.push(jobs.shift()); }
  }
  let audio = group[0].audio;
  if (group.length > 1) {
    audio = new Float32Array(group.reduce((n, j) => n + j.audio.length, 0));
    let o = 0; for (const j of group) { audio.set(j.audio, o); o += j.audio.length; }
  }
  const secs = audio.length / SR;
  busy = secs;
  const id = nextId++;
  const voiced = group.reduce((n, j) => n + (j.opts.voiced || 0), 0);
  const keep = group[0].opts.live && audio.length > 8 * SR && !group[0].opts.retry ? audio.slice() : null;
  callbacks.set(id, (err, text, ms) => {
    stats.audio += secs; stats.ms += ms || 0; stats.passes++;
    // Whisper sometimes writes only part of a long window. If far too few words
    // came back for the length of the audio, redo it as two shorter halves.
    const words = (text || '').split(/\s+/).filter(Boolean).length;
    if (!err && keep && words < secs * 0.7 && backlogSec() < 15) {
      const cut = quietestCut(keep);
      const mk = (a, v) => ({ audio: a, opts: { live: true, retry: true, voiced: v } });
      const h1 = mk(keep.slice(0, cut), voiced * cut / keep.length), h2 = mk(keep.slice(cut), voiced * (1 - cut / keep.length));
      const halves = [undefined, undefined];
      const finish = () => {
        if (halves[0] === undefined || halves[1] === undefined) return;
        const joined = (halves[0] + ' ' + halves[1]).trim();
        const best = joined.split(/\s+/).filter(Boolean).length > words ? joined : text;
        group.forEach((j, i) => j.resolve({ text: i ? '' : best, ms }));
      };
      h1.resolve = (r) => { halves[0] = r.text || ''; finish(); };
      h2.resolve = (r) => { halves[1] = r.text || ''; finish(); };
      h1.reject = h2.reject = (e) => group.forEach(j => j.reject(e));
      jobs.unshift(h1, h2);
    } else {
      group.forEach((j, i) => err ? j.reject(err) : j.resolve({ text: i ? '' : text, ms }));
    }
  });
  inflight = { id, copy: audio.slice() };
  worker.postMessage({ type: 'run', id, audio, seconds: audio.length / SR }, [audio.buffer]);
  updateBacklog();
}

modelSel.onchange = async () => {
  store.set('model2', modelSel.value); gpuFailures = 0; forceCpu = false;
  if (online) stopOnline();
  if (live) await stopLive();
  if (isGoogle()) {
    if (worker) { worker.terminate(); worker = null; ready = false; loading = false; }   // free memory
    showGoogleStatus();
  } else loadModel();
  updateButtons();
};
function showGoogleStatus() {
  setStatus('Google speech (online): press Microphone to start. Microphone only, needs internet; nothing to download.');
  setHint('');
}
const NEED_OFFLINE = 'Tab audio, screen audio and audio files use an offline model. Choose one in the Model menu (Small recommended); it downloads once.';
engineSel.onchange = () => { store.set('engine', engineSel.value); gpuFailures = 0; forceCpu = false; loadModel(); };

// ---------- Text output ----------
const JUNK = new Set(['شکریہ', 'شکریہ۔', 'شکریہ!', 'thank you', 'thank you.', 'thanks for watching!', '...', '…']);
// Common misspellings the smaller Whisper models make in Urdu. Only whole words
// that are not themselves valid Urdu are listed, so a correct word is never changed.
const FIX = {
  'جمین': 'زمین', 'آسوان': 'آسمان', 'جندگی': 'زندگی', 'زندگے': 'زندگی',
  'تماری': 'تمہاری', 'تمارے': 'تمہارے', 'تمارا': 'تمہارا', 'تمیں': 'تمہیں',
  'پریزگاری': 'پرہیزگاری', 'پریزگار': 'پرہیزگار', 'تقوہ': 'تقویٰ',
};
const FIX_RE = new RegExp(`(^|[\\s،۔؟!])(${Object.keys(FIX).join('|')})(?=$|[\\s،۔؟!])`, 'gu');
function clean(text, voicedSec) {
  let t = (text || '').replace(/\s+/g, ' ').trim();
  t = t.replace(FIX_RE, (m, pre, w) => pre + FIX[w]);
  t = t.replace(/(\S+)(?:\s+\1){3,}/gu, '$1');               // "و و و و و" loops
  t = t.replace(/(.{6,}?)(?:\s*\1){2,}/gu, '$1');            // repeated phrases
  if (/^[\s\p{P}\p{S}]*$/u.test(t)) return '';
  if (voicedSec < 1.5 && JUNK.has(t.toLowerCase())) return ''; // typical Whisper "silence" hallucinations
  if (/(subscribe|سبسکرائب)/i.test(t) && voicedSec < 3) return '';
  return t;
}
let lastAppend = 0, lastText = '';
function append(text) {
  if (!text || text === lastText) return;   // drop an exact echo of the previous part
  lastText = text;
  const nearBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 60;
  lastAppend = Date.now();
  out.value += (out.value && !out.value.endsWith('\n') ? ' ' : '') + text;
  store.set('transcript', out.value);
  if (nearBottom) out.scrollTop = out.scrollHeight;
}

// ---------- Live segmentation ----------
// Cuts audio at natural pauses so Whisper sees whole phrases. No audio is thrown
// away unless it is truly silent: long speech is split at its quietest moment
// and the rest carries over to the next part.
const F = SR / 10;   // 100 ms frames
class Segmenter {
  constructor(onSeg, { minS = 3, maxS = 12, silFrames = 5 } = {}) {
    this.onSeg = onSeg; this.minF = minS * 10; this.maxF = maxS * 10; this.silF = silFrames;
    this.frames = []; this.rms = []; this.trail = 0; this.hist = []; this.rest = new Float32Array(0); this.level = 0;
  }
  push(x) {
    let a = x;
    if (this.rest.length) { a = new Float32Array(this.rest.length + x.length); a.set(this.rest); a.set(x, this.rest.length); }
    let i = 0;
    for (; i + F <= a.length; i += F) this.frame(a.slice(i, i + F));
    this.rest = a.slice(i);
  }
  threshold() {
    // Background level = quiet end of the last 10 s; capped so steady speech or music never counts as "silence".
    const h = [...this.hist].sort((p, q) => p - q);
    const floor = h.length ? h[Math.floor(h.length * 0.1)] : 0.005;
    return Math.min(0.02, Math.max(0.003, floor * 2));
  }
  frame(f) {
    let s = 0; for (let i = 0; i < f.length; i++) s += f[i] * f[i];
    const rms = Math.sqrt(s / f.length);
    this.level = rms;
    this.hist.push(rms); if (this.hist.length > 100) this.hist.shift();
    const speech = rms > this.threshold();
    if (!this.frames.length || (!this.hasSpeech() && !speech)) {
      // keep only a short lead-in before speech starts
      this.frames.push(f); this.rms.push(rms);
      if (this.frames.length > 3) { this.frames.shift(); this.rms.shift(); }
      if (!speech) return;
    } else { this.frames.push(f); this.rms.push(rms); }
    this.trail = speech ? 0 : this.trail + 1;
    const n = this.frames.length;
    if (n >= this.minF && this.trail >= this.silF) this.emit(n);
    else if (n >= this.maxF) {
      // cut at the quietest 100 ms in the last 4 s, carry the remainder over
      let k = n - 1, lo = Infinity;
      for (let j = n - 1; j >= Math.max(this.minF, n - 40); j--) if (this.rms[j] < lo) { lo = this.rms[j]; k = j; }
      this.emit(k + 1);
    }
  }
  hasSpeech() { const t = this.threshold(); return this.rms.some(r => r > t); }
  emit(k) {
    const fr = this.frames.splice(0, k), rm = this.rms.splice(0, k);
    this.trail = 0;
    const t = this.threshold();
    const voiced = rm.filter(r => r > t).length / 10;
    if (Math.max(...rm) < 0.004 || voiced < 0.2) return;   // silence only
    const a = new Float32Array(fr.length * F);
    fr.forEach((x, i) => a.set(x, i * F));
    this.onSeg(a, voiced);
  }
  end() {
    if (this.rest.length) { const p = new Float32Array(F); p.set(this.rest); this.rest = new Float32Array(0); this.frames.push(p); this.rms.push(0); }
    if (this.frames.length) this.emit(this.frames.length);
  }
}

// Down-sample any rate to 16 kHz (box filter, good enough for speech).
class Resampler {
  constructor(inRate) { this.r = inRate / SR; this.pos = 0; this.prev = new Float32Array(0); }
  push(x) {
    let a = x;
    if (this.prev.length) { a = new Float32Array(this.prev.length + x.length); a.set(this.prev); a.set(x, this.prev.length); }
    if (this.r === 1) { this.prev = new Float32Array(0); return a; }
    const outN = Math.floor((a.length - this.pos) / this.r);
    const o = new Float32Array(Math.max(0, outN));
    let p = this.pos;
    for (let k = 0; k < outN; k++) {
      const s = Math.floor(p), e = Math.min(a.length, Math.floor(p + this.r));
      let sum = 0; for (let i = s; i < e; i++) sum += a[i];
      o[k] = sum / Math.max(1, e - s); p += this.r;
    }
    const used = Math.floor(p);
    this.prev = a.slice(used); this.pos = p - used;
    return o;
  }
}

// ---------- Live capture ----------
let live = null;   // { ctx, stream, kind, seg, ... }

async function startLive(stream, kind, label, { playback = false } = {}) {
  stopOnline();
  await stopLive();
  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule(new URL('./recorder-worklet.js', import.meta.url));
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'recorder');
  const mute = ctx.createGain(); mute.gain.value = 0;
  src.connect(node); node.connect(mute); mute.connect(ctx.destination);
  if (playback) src.connect(ctx.destination);   // keep hearing the captured tab
  const rs = new Resampler(ctx.sampleRate);
  const w = liveWindow();
  const seg = new Segmenter((audio, voicedSec) => {
    transcribe(audio, { live: true, voiced: voicedSec }).then(r => r.text && append(clean(r.text, voicedSec))).catch(e => { if (e.message !== 'stopped') setHint('Transcription error: ' + e.message); });
  }, { minS: w.min, maxS: w.max });
  const rec = { chunks: [], samples: 0 };
  node.port.onmessage = (e) => {
    const x = rs.push(e.data);
    seg.push(x);
    if (rec.samples < MAX_REC) { rec.chunks.push(x); rec.samples += x.length; }   // kept for "Improve"
  };
  stream.getTracks().forEach(t => t.addEventListener('ended', () => { if (live?.stream === stream) stopLive(); }));
  cancelImprove();
  if (out.value && !out.value.endsWith('\n')) { out.value += '\n'; store.set('transcript', out.value); }
  live = { ctx, stream, kind, seg, label, rec, start: out.value.length };
  lastRec = null; $('improve').hidden = true;
  lastText = '';
  if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
  $('live').hidden = false; $('livetext').textContent = 'Listening: ' + label;
  $('stop').hidden = false;
  document.querySelectorAll('.src').forEach(b => b.classList.toggle('on', b.id === kind));
  if (!ready && !loading) loadModel();
  if (!ready) setHint('Audio is being recorded and will be written as soon as the model is ready.');
  meterLoop();
}

async function stopLive() {
  if (!live) return;
  const l = live; live = null;
  l.seg.end();
  l.stream.getTracks().forEach(t => t.stop());
  if (l.rec.samples > 3 * SR) { lastRec = { ...l.rec, start: l.start, prefix: out.value.slice(0, l.start) }; }
  try { await l.ctx.close(); } catch {}
  $('live').hidden = true; $('stop').hidden = !fileBusy && !stopping;
  document.querySelectorAll('.src').forEach(b => b.classList.remove('on'));
}

function meterLoop() {
  if (!live) return;
  const v = Math.min(1, (live.seg.level || 0) * 8);
  $('level').style.width = (v * 100).toFixed(0) + '%';
  requestAnimationFrame(meterLoop);
}

function updateBacklog() {
  if (!ready) return;
  const behind = backlogSec();
  const rtf = stats.audio > 5 ? stats.ms / 1000 / stats.audio : 0;
  const per = stats.passes ? stats.ms / 1000 / stats.passes : 0;
  const speed = rtf ? ` Speed: ${rtf.toFixed(2)}× real time, ${per.toFixed(1)} s per pass${rtf > 1 ? ' (too slow for live on this device; pick a smaller model)' : ''}.` : '';
  if (live) setHint(behind > 12 ? `Writing ${Math.round(behind)} s behind, nothing is lost.${speed}` : speed.trim());
  else if (behind > 0) setHint(`Finishing the last ${Math.round(behind)} s of audio…${speed}`);
}
function onIdle() {
  if (!live && !fileBusy && stopping) { stopping = false; $('stop').hidden = true; $('stop').textContent = '■ Stop'; setHint('Done.'); }
  offerImprove();
}
let stopping = false;

function updateButtons() {
  $('forget').disabled = loading;
  $('dl').hidden = ready || loading || isGoogle();
  $('engine').hidden = isGoogle();
}
$('dl').onclick = () => loadModel();

// Microphone
$('mic').onclick = async () => {
  if (isGoogle()) { if (online) stopOnline(); else { cancelImprove(); await stopLive(); startOnline(); } return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    await startLive(stream, 'mic', 'microphone');
  } catch (e) {
    setHint('Microphone blocked or unavailable. Allow microphone access for this page and try again. (' + e.name + ')');
  }
};

// Screen / system audio (desktop Chrome/Edge). On Windows, choose "Entire screen" and tick "Share system audio".
$('screen').onclick = async () => {
  if (isGoogle()) { setHint(NEED_OFFLINE); return; }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: 'include', selfBrowserSurface: 'exclude' });
    stream.getVideoTracks().forEach(t => t.stop());
    if (!stream.getAudioTracks().length) { setHint('No audio was shared. Try again and tick "Share tab audio" or "Share system audio" in Chrome\'s picker.'); return; }
    await startLive(new MediaStream(stream.getAudioTracks()), 'screen', 'shared audio');
  } catch (e) {
    if (e.name !== 'NotAllowedError') setHint('Could not capture screen audio: ' + e.message);
  }
};

// Tab audio (extension only): the toolbar icon hands us a capture id for the current tab.
async function startTab(streamId, title) {
  if (isGoogle()) { setHint(NEED_OFFLINE + ' Then click the extension icon on the tab again.'); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } }, video: false,
    });
    await startLive(stream, 'tab', title || 'browser tab', { playback: true });
  } catch (e) {
    setHint('Could not capture that tab: ' + e.message + '. Go to the tab and click the extension icon again.');
  }
}
$('tab').onclick = () => setHint('Open the tab you want (YouTube, a meeting, a news site), then click the extension icon in Chrome\'s toolbar, or press Alt+Shift+U. Its audio will appear here as Urdu text.');

if (IS_EXT) {
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'tab-stream') startTab(msg.streamId, msg.title);
    if (msg?.type === 'tab-error') setHint(msg.message);
  });
  chrome.storage.session.get('pending').then(({ pending }) => {
    if (pending && Date.now() - pending.at < 20000) {
      chrome.storage.session.remove('pending');
      if (pending.streamId) startTab(pending.streamId, pending.title);
      else if (pending.error) setHint(pending.error);
    }
  }).catch(() => {});
}

// ---------- Audio files ----------
let fileBusy = false;
document.querySelector('label.file').addEventListener('click', (e) => { if (isGoogle()) { e.preventDefault(); setHint(NEED_OFFLINE); } });
$('file').onchange = async (ev) => {
  const f = ev.target.files?.[0]; ev.target.value = '';
  if (!f) return;
  await stopLive();
  fileBusy = true; $('stop').hidden = false;
  try {
    setHint('Reading ' + f.name + '…');
    const buf = await f.arrayBuffer();
    const tmp = new AudioContext();
    const decoded = await tmp.decodeAudioData(buf);
    tmp.close();
    const frames = Math.ceil(decoded.duration * SR);
    const off = new OfflineAudioContext(1, frames, SR);
    const s = off.createBufferSource(); s.buffer = decoded; s.connect(off.destination); s.start();
    const audio = (await off.startRendering()).getChannelData(0);
    const parts = [];
    const seg = new Segmenter((a, v) => parts.push([a, v]), { minS: 10, maxS: 28, silFrames: 4 });
    seg.push(audio); seg.end();
    if (!parts.length) { setHint('No speech found in that file.'); return; }
    if (!ready && !loading) loadModel();
    if (out.value && !out.value.endsWith('\n')) out.value += '\n';
    lastAppend = Date.now();
    for (let i = 0; i < parts.length && fileBusy; i++) {
      setHint(`Transcribing ${f.name}: part ${i + 1} of ${parts.length}${ready ? '' : ' (waiting for model)'}…`);
      const r = await transcribe(parts[i][0]);
      const t = clean(r.text, parts[i][1]);
      if (t) { out.value += (out.value && !out.value.endsWith('\n') ? ' ' : '') + t; store.set('transcript', out.value); out.scrollTop = out.scrollHeight; }
    }
    setHint(fileBusy ? `Finished ${f.name}.` : 'Stopped.');
  } catch (e) {
    if (e.message === 'stopped') setHint('Stopped.'); else
    setHint('Could not read that file: ' + (e.message || e.name) + '. Try MP3, WAV, M4A or OGG.');
  } finally {
    fileBusy = false; if (!live) $('stop').hidden = true;
  }
};

$('stop').onclick = async () => {
  if (online) { stopOnline(); setHint('Stopped.'); return; }
  if (stopping || fileBusy) {           // second press: throw away what is still waiting
    fileBusy = false; stopping = false;
    jobs.splice(0).forEach(j => j.reject(new Error('stopped')));
    $('stop').hidden = !busy; $('stop').textContent = '■ Stop'; setHint('Stopped.');
    return;
  }
  await stopLive();                     // stop listening, but finish writing what was heard
  if (backlogSec() > 0) { stopping = true; $('stop').hidden = false; $('stop').textContent = '✕ Discard the rest'; updateBacklog(); }
  else { setHint('Stopped.'); offerImprove(); }
};

// ---------- Improve: rewrite the last live recording with Large v3 Turbo ----------
const TURBO = 'onnx-community/whisper-large-v3-turbo';
const MAX_REC = 90 * 60 * SR;   // keep up to 90 minutes of audio
let lastRec = null, improving = null;

function offerImprove() {
  const b = $('improve');
  if (!lastRec || live || busy || jobs.length || improving || modelSel.value === TURBO) { if (!improving) b.hidden = true; return; }
  const mins = lastRec.samples / SR / 60;
  b.textContent = `✦ Improve with Large v3 Turbo (${mins < 1 ? Math.round(mins * 60) + ' s' : mins.toFixed(1) + ' min'} of audio)`;
  b.hidden = false;
}

function cancelImprove() {
  if (!improving) return;
  improving.worker.terminate(); improving = null;
  $('bar').hidden = true; $('improve').textContent = '✦ Improve with Large v3 Turbo'; $('improve').hidden = true;
}

$('improve').onclick = async () => {
  if (improving) { cancelImprove(); setHint('Improvement cancelled. The live text is unchanged.'); offerImprove(); return; }
  const recd = lastRec; if (!recd) return;
  const audio = new Float32Array(recd.samples);
  let o = 0; for (const c of recd.chunks) { audio.set(c, o); o += c.length; }
  const parts = [];
  const sg = new Segmenter((a) => parts.push(a), { minS: 10, maxS: 28, silFrames: 4 });
  sg.push(audio); sg.end();
  if (!parts.length) { setHint('No speech found in the recording.'); return; }

  // Free the GPU for the big model: unload the live model (it reloads when you next start listening).
  if (worker) { worker.terminate(); worker = null; ready = false; updateButtons(); setStatus('Live model unloaded while improving. It reloads when you start listening again.'); }
  const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const job = improving = { worker: w };
  $('improve').textContent = '✕ Cancel improving';
  const bar = (pct, text) => { $('bar').hidden = false; $('barfill').style.width = pct.toFixed(1) + '%'; $('bartext').textContent = text; };
  const dl = {};
  const call = (msg, transfer) => new Promise((resolve, reject) => {
    w.onmessage = ({ data }) => {
      if (data.type === 'progress' && data.total) {
        dl[data.file] = { l: data.status === 'done' ? data.total : data.loaded, t: data.total };
        let l = 0, t = 0; for (const f of Object.values(dl)) { l += f.l; t += f.t; }
        bar(l / t * 100, `Downloading Large v3 Turbo (once): ${(l / 1e6).toFixed(0)} of ${(t / 1e6).toFixed(0)} MB`);
      } else if (data.type === 'status') bar(0, data.text);
      else if (data.type === 'ready' || data.type === 'result') resolve(data);
      else if (data.type === 'error') reject(new Error(data.message));
    };
    w.postMessage(msg, transfer);
  });
  try {
    bar(0, 'Loading Large v3 Turbo…');
    await call({ type: 'load', model: TURBO, pref: forceCpu ? 'cpu' : engineSel.value });
    const texts = []; const t0 = performance.now(); let doneSec = 0;
    const total = parts.reduce((n, p) => n + p.length / SR, 0);
    for (let i = 0; i < parts.length; i++) {
      if (improving !== job) return;
      const left = doneSec ? ((performance.now() - t0) / 1000 / doneSec) * (total - doneSec) : 0;
      bar(doneSec / total * 100, `Improving with Large v3 Turbo: part ${i + 1} of ${parts.length}${left ? `, about ${Math.max(1, Math.round(left / 60))} min left` : ''}. You can keep using the page.`);
      const secs = parts[i].length / SR;
      const r = await call({ type: 'run', id: i, audio: parts[i], seconds: secs }, [parts[i].buffer]);
      texts.push(clean(r.text, 99)); doneSec += secs;
    }
    if (improving !== job) return;
    const better = texts.filter(Boolean).join(' ');
    // Swap the live text of that session for the improved text, if the text around it is unchanged.
    if (out.value.slice(0, recd.start) === recd.prefix && !live) {
      const end = out.value.indexOf('\n', recd.start);
      out.value = recd.prefix + better + (end === -1 ? '' : out.value.slice(end));
      setHint('Improved: the live text was replaced with the Large v3 Turbo version.');
    } else {
      out.value += (out.value.endsWith('\n') || !out.value ? '' : '\n') + '[Improved] ' + better;
      setHint('Improved text added at the end (the earlier text had been edited, so it was kept).');
    }
    store.set('transcript', out.value); store.set('have:' + TURBO, '1');
    lastRec = null;
  } catch (e) {
    if (improving === job) setHint('Could not improve: ' + e.message + (GPU_ERR.test(e.message) ? ' Your GPU ran out of resources; try Engine: CPU only (slower) and Improve again.' : ''));
  } finally {
    if (improving === job) { w.terminate(); improving = null; $('bar').hidden = true; $('improve').hidden = true; offerImprove(); }
  }
};

// ---------- Online mode: Chrome's built-in speech recognition (Google) ----------
// Free and fast, but microphone only and it sends audio to Google, so it needs internet.
const SR_API = window.SpeechRecognition || window.webkitSpeechRecognition;
let online = null;
$('online').hidden = true;   // Google mode is chosen in the Model menu and started with Microphone

function stopOnline() {
  if (!online) return;
  const o = online; online = null;
  try { o.rec.abort(); } catch {}
  $('interim').hidden = true; $('interim').textContent = '';
  $('online').classList.remove('on'); $('mic').classList.remove('on');
  $('live').hidden = true;
  if (!live && !fileBusy && !stopping) $('stop').hidden = true;
}

function startOnline() {
  if (!navigator.onLine) { setHint('Google mode needs internet. To keep going, switch the Model menu to an offline model (Small) to work without internet.'); return; }
  const rec = new SR_API();
  rec.lang = 'ur-PK';
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  const o = online = { rec, fails: 0, t: Date.now() };
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) append(clean(r[0].transcript, 99));
      else interim += r[0].transcript;
    }
    o.fails = 0;
    $('interim').textContent = interim; $('interim').hidden = !interim;
  };
  rec.onerror = (e) => {
    if (online !== o) return;
    const msg = {
      'not-allowed': 'Microphone or speech service blocked. Allow the microphone for this page and try again.',
      'service-not-allowed': 'Chrome\'s speech service is not available here. Instead, switch the Model menu to an offline model (Small) to work without internet.',
      'network': 'Google mode lost its internet connection. To keep going, switch the Model menu to an offline model (Small) to work without internet.',
      'language-not-supported': 'This browser\'s speech service does not support Urdu. Instead, switch the Model menu to an offline model (Small) to work without internet.',
      'audio-capture': 'No microphone found.',
    }[e.error];
    if (msg) { setHint(msg); stopOnline(); }
  };
  // Chrome stops after a pause or about a minute: restart until the person presses Stop.
  rec.onend = () => {
    if (online !== o) return;
    // only count quick failures (ended within 1.5 s); normal pauses just restart
    if (Date.now() - o.t < 1500) o.fails++; else o.fails = 0;
    if (o.fails > 5) { setHint('Google mode keeps stopping. Check your internet, or switch the Model menu to an offline model (Small) to work without internet.'); stopOnline(); return; }
    setTimeout(() => { if (online === o) try { o.t = Date.now(); rec.start(); } catch { stopOnline(); } }, 250);
  };
  try { rec.start(); } catch (e) { setHint('Could not start Google mode: ' + e.message); online = null; return; }
  if (out.value && !out.value.endsWith('\n')) { out.value += '\n'; store.set('transcript', out.value); }
  lastText = '';
  $('online').classList.add('on'); $('mic').classList.add('on');
  $('live').hidden = false; $('livetext').textContent = 'Listening online (Google, microphone only)';
  $('level').style.width = '0';
  $('stop').hidden = false;
  setHint('Google mode: microphone only, needs internet, audio goes to Google. Grey text is the draft; it turns final in the box below.');
}

$('online').onclick = async () => {
  if (online) { stopOnline(); return; }
  cancelImprove(); await stopLive();
  startOnline();
};
window.addEventListener('offline', () => { if (online) { setHint('Internet lost, so Google mode stopped. To keep going, switch the Model menu to an offline model (Small) to work without internet.'); stopOnline(); } });

// ---------- Footer actions ----------
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(out.value); setHint('Copied.'); }
  catch { out.select(); document.execCommand('copy'); setHint('Copied.'); }
};
$('save').onclick = () => {
  const blob = new Blob(['﻿' + out.value], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  a.href = URL.createObjectURL(blob);
  a.download = `urdu-transcript-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.txt`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$('clear').onclick = () => {
  if (!out.value) return;
  if ($('clear').dataset.armed) { out.value = ''; store.set('transcript', ''); delete $('clear').dataset.armed; $('clear').textContent = 'Clear'; return; }
  $('clear').dataset.armed = '1'; $('clear').textContent = 'Tap again to clear';
  setTimeout(() => { delete $('clear').dataset.armed; $('clear').textContent = 'Clear'; }, 3000);
};
$('forget').onclick = async () => {
  if (!$('forget').dataset.armed) {
    $('forget').dataset.armed = '1'; $('forget').textContent = 'Click again to delete all downloaded models';
    setTimeout(() => { delete $('forget').dataset.armed; $('forget').textContent = 'Delete downloaded models'; }, 4000);
    return;
  }
  await caches.delete('transformers-cache').catch(() => {});
  setStatus('Downloaded models deleted. The selected model will download again when you next use it.');
  delete $('forget').dataset.armed; $('forget').textContent = 'Delete downloaded models';
  MODELS.forEach(m => store.set('have:' + m.id, ''));
};

// ---------- Install as an app (web app only) ----------
{
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const inApp = /FBAN|FBAV|Instagram|WhatsApp|Line\/|wv\)/i.test(navigator.userAgent);
  const btn = $('install');
  let deferred = null;
  const howTo = () => ios
    ? 'To install on iPhone/iPad: open this page in Safari, tap the Share button (square with an arrow), then "Add to Home Screen".'
    : inApp
      ? 'This page is open inside another app. Open it in Chrome (menu ⋮ › "Open in Chrome"), then tap Install app.'
      : 'To install: open Chrome\'s menu ⋮ and choose "Install app" or "Add to Home screen". On a computer, use the install icon at the right of the address bar.';
  if (!IS_EXT && !standalone) {
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; btn.hidden = false; });
    // No automatic prompt (iPhone, in-app browsers, some phones): still show the button, with instructions.
    setTimeout(() => { if (!deferred) btn.hidden = false; }, ios || inApp ? 0 : 3000);
    btn.onclick = async () => {
      if (!deferred) { setHint(howTo()); return; }
      deferred.prompt();
      const { outcome } = await deferred.userChoice.catch(() => ({}));
      deferred = null;
      if (outcome === 'accepted') btn.hidden = true;
    };
    window.addEventListener('appinstalled', () => { btn.hidden = true; setHint('Installed. Open "Urdu STT" from your home screen or app list.'); });
  }
}

// ---------- Start ----------
window.addEventListener('online', () => { if (!ready && !loading && store.get('have:' + modelSel.value, '')) loadModel(); });
if (isGoogle()) { showGoogleStatus(); updateButtons(); }
else if (store.get('have:' + modelSel.value, '')) loadModel();
else {
  const m = MODELS.find(x => x.id === modelSel.value);
  updateButtons();
  setStatus(`Pick a model, then choose a source to start. The first use downloads the ${m.name} model (${m.size}) once; after that it works offline.`);
}
