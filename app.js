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
const DEFAULT_MODEL = 'onnx-community/whisper-small';
const SR = 16000;
const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

// ---------- UI setup ----------
const modelSel = $('model'), engineSel = $('engine'), out = $('out');
modelSel.innerHTML = MODELS.map(m => `<option value="${m.id}">${m.name}: ${m.note} (${m.size})</option>`).join('');
modelSel.value = store.get('model', DEFAULT_MODEL);
engineSel.value = store.get('engine', 'auto');
out.value = store.get('transcript', '');
out.addEventListener('input', () => store.set('transcript', out.value));

function setStatus(t) { $('status').textContent = t; }
function setHint(t) { $('hint').textContent = t || ''; }

// ---------- Worker / model ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let ready = false, device = '', loading = false;
let files = {};
let jobs = [];           // segments waiting for transcription
let busy = false, nextId = 1;
const callbacks = new Map();

function loadModel() {
  ready = false; loading = true; files = {};
  const m = MODELS.find(x => x.id === modelSel.value);
  setStatus(`Preparing ${m.name} model… (first time downloads ${m.size}, then works offline)`);
  worker.postMessage({ type: 'load', model: modelSel.value, pref: engineSel.value });
  updateButtons();
}

function showProgress() {
  let loaded = 0, total = 0;
  for (const f of Object.values(files)) { loaded += f.loaded; total += f.total; }
  const bar = $('bar');
  if (!total) { bar.hidden = true; return; }
  bar.hidden = false;
  const pct = Math.min(100, loaded / total * 100);
  $('barfill').style.width = pct.toFixed(1) + '%';
  $('bartext').textContent = `Downloading model: ${(loaded / 1e6).toFixed(0)} of ${(total / 1e6).toFixed(0)} MB (${pct.toFixed(0)}%)`;
}

worker.onmessage = ({ data }) => {
  if (data.type === 'progress') {
    if (data.total) { files[data.file] = { loaded: data.status === 'done' ? data.total : data.loaded, total: data.total }; showProgress(); }
  } else if (data.type === 'status') {
    setStatus(data.text);
  } else if (data.type === 'ready') {
    ready = true; loading = false; device = data.device;
    $('bar').hidden = true;
    const m = MODELS.find(x => x.id === data.model);
    setStatus(`Ready: ${m?.name ?? ''} model on ${device === 'webgpu' ? 'GPU' : 'CPU'}. Works offline.`);
    try { navigator.storage?.persist?.(); } catch {}
    store.set('have:' + data.model, '1');
    updateButtons(); pump();
  } else if (data.type === 'result') {
    const cb = callbacks.get(data.id); callbacks.delete(data.id);
    busy = false; cb?.(null, data.text, data.ms); pump();
  } else if (data.type === 'error') {
    if (data.during === 'load') {
      loading = false; $('bar').hidden = true;
      const offline = !navigator.onLine ? ' You are offline, and this model has not been downloaded yet.' : '';
      setStatus('Could not load the model.' + offline + ' ' + data.message);
      updateButtons();
    } else {
      const cb = callbacks.get(data.id); callbacks.delete(data.id);
      busy = false; cb?.(new Error(data.message)); pump();
    }
  }
};

function transcribe(audio, opts = {}) {
  return new Promise((resolve, reject) => {
    jobs.push({ audio, opts, resolve, reject });
    pump();
  });
}
function pump() {
  updateBacklog();
  if (busy || !ready || !jobs.length) return;
  const j = jobs.shift(); busy = true;
  const id = nextId++;
  callbacks.set(id, (err, text, ms) => err ? j.reject(err) : j.resolve({ text, ms }));
  worker.postMessage({ type: 'run', id, audio: j.audio, long: !!j.opts.long }, [j.audio.buffer]);
  updateBacklog();
}

modelSel.onchange = () => { store.set('model', modelSel.value); loadModel(); };
engineSel.onchange = () => { store.set('engine', engineSel.value); loadModel(); };

// ---------- Text output ----------
const JUNK = new Set(['شکریہ', 'شکریہ۔', 'شکریہ!', 'thank you', 'thank you.', 'thanks for watching!', '...', '…']);
function clean(text, voicedSec) {
  let t = (text || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/(\S+)(?:\s+\1){3,}/gu, '$1');               // "و و و و و" loops
  t = t.replace(/(.{6,}?)(?:\s*\1){2,}/gu, '$1');            // repeated phrases
  if (/^[\s\p{P}\p{S}]*$/u.test(t)) return '';
  if (voicedSec < 1.5 && JUNK.has(t.toLowerCase())) return ''; // typical Whisper "silence" hallucinations
  if (/(subscribe|سبسکرائب)/i.test(t) && voicedSec < 3) return '';
  return t;
}
let lastAppend = 0;
function append(text) {
  if (!text) return;
  const nearBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 60;
  const now = Date.now();
  let sep = '';
  if (out.value) sep = (now - lastAppend > 6000) ? '\n' : ' ';
  lastAppend = now;
  out.value += sep + text;
  store.set('transcript', out.value);
  if (nearBottom) out.scrollTop = out.scrollHeight;
}

// ---------- Live segmentation (speech activity based) ----------
// Cuts audio into sentences at natural pauses so Whisper sees whole phrases.
class Segmenter {
  constructor(onSeg, { minS = 2.5, maxS = 9, silFrames = 6 } = {}) {
    this.onSeg = onSeg; this.minF = minS * 10; this.maxF = maxS * 10; this.silF = silFrames;
    this.frames = []; this.voiced = 0; this.trail = 0; this.floor = 0.01; this.rest = new Float32Array(0);
  }
  push(x) {
    let a = x;
    if (this.rest.length) { a = new Float32Array(this.rest.length + x.length); a.set(this.rest); a.set(x, this.rest.length); }
    const F = SR / 10; let i = 0;
    for (; i + F <= a.length; i += F) this.frame(a.slice(i, i + F));
    this.rest = a.slice(i);
  }
  frame(f) {
    let s = 0; for (let i = 0; i < f.length; i++) s += f[i] * f[i];
    const rms = Math.sqrt(s / f.length);
    this.level = rms;
    this.floor = rms < this.floor ? rms * 0.5 + this.floor * 0.5 : this.floor * 0.997 + rms * 0.003;
    const thr = Math.max(0.004, this.floor * 2.5);
    const speech = rms > thr;
    if (!this.voiced && !speech) {          // keep only a little lead-in silence
      this.frames.push(f); if (this.frames.length > 3) this.frames.shift(); return;
    }
    this.frames.push(f);
    if (speech) { this.voiced++; this.trail = 0; } else this.trail++;
    const n = this.frames.length;
    if ((n >= this.minF && this.trail >= this.silF) || n >= this.maxF) this.flush();
  }
  flush() {
    const n = this.frames.length;
    if (this.voiced >= 3 && n) {
      const a = new Float32Array(n * (SR / 10));
      this.frames.forEach((f, i) => a.set(f, i * (SR / 10)));
      this.onSeg(a, this.voiced / 10);
    }
    this.frames = []; this.voiced = 0; this.trail = 0;
  }
  end() { if (this.rest.length) { const p = new Float32Array(SR / 10); p.set(this.rest); this.rest = new Float32Array(0); this.frame(p); } this.flush(); }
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
  await stopLive();
  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule(new URL('./recorder-worklet.js', import.meta.url));
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'recorder');
  const mute = ctx.createGain(); mute.gain.value = 0;
  src.connect(node); node.connect(mute); mute.connect(ctx.destination);
  if (playback) src.connect(ctx.destination);   // keep hearing the captured tab
  const rs = new Resampler(ctx.sampleRate);
  const seg = new Segmenter((audio, voicedSec) => {
    transcribe(audio).then(r => append(clean(r.text, voicedSec))).catch(e => setHint('Transcription error: ' + e.message));
  });
  node.port.onmessage = (e) => { seg.push(rs.push(e.data)); };
  stream.getTracks().forEach(t => t.addEventListener('ended', () => { if (live?.stream === stream) stopLive(); }));
  live = { ctx, stream, kind, seg, label };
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
  try { await l.ctx.close(); } catch {}
  $('live').hidden = true; $('stop').hidden = !fileBusy;
  document.querySelectorAll('.src').forEach(b => b.classList.remove('on'));
}

function meterLoop() {
  if (!live) return;
  const v = Math.min(1, (live.seg.level || 0) * 8);
  $('level').style.width = (v * 100).toFixed(0) + '%';
  requestAnimationFrame(meterLoop);
}

function updateBacklog() {
  const n = jobs.length + (busy ? 1 : 0);
  if (!ready) return;
  if (n > 2) setHint(`Catching up: ${n} parts waiting. A smaller model or the GPU engine is faster.`);
  else if (live) setHint('');
}

function updateButtons() {
  $('forget').disabled = loading;
  $('dl').hidden = ready || loading;
}
$('dl').onclick = () => loadModel();

// Microphone
$('mic').onclick = async () => {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    await startLive(stream, 'mic', 'microphone');
  } catch (e) {
    setHint('Microphone blocked or unavailable. Allow microphone access for this page and try again. (' + e.name + ')');
  }
};

// Screen / system audio (desktop Chrome/Edge). On Windows, choose "Entire screen" and tick "Share system audio".
$('screen').onclick = async () => {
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
    const seg = new Segmenter((a, v) => parts.push([a, v]), { minS: 8, maxS: 28, silFrames: 3 });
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
  fileBusy = false;
  jobs.splice(0).forEach(j => j.reject(new Error('stopped')));
  await stopLive(); setHint('Stopped.');
};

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

// ---------- Start ----------
window.addEventListener('online', () => { if (!ready && !loading && store.get('have:' + modelSel.value, '')) loadModel(); });
if (store.get('have:' + modelSel.value, '')) loadModel();
else {
  const m = MODELS.find(x => x.id === modelSel.value);
  updateButtons();
  setStatus(`Pick a model, then choose a source to start. The first use downloads the ${m.name} model (${m.size}) once; after that it works offline.`);
}
