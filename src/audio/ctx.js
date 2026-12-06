// Shared Web Audio master graph, asset decoder cache, voice-over music ducking, and mute control.
// Everything (music, battle SFX, ElevenLabs voices, menu UI ticks) routes through ONE AudioContext and master GainNode
// so Open Web Arcade's audio limiter / volume slider and the 'M' mute hotkey control 100% of game audio cleanly.
let ctx = null;
let master = null;
let musicDuck = null;
let musicBus = null;
let voiceBus = null;
let uiBus = null;
let muted = false;
let duckDepth = 1;
const cache = new Map();       // url -> Promise<AudioBuffer | null>
const unlockListeners = new Set();
const muteListeners = new Set();

try { muted = localStorage.getItem('vm_muted') === '1'; } catch { /* ignore */ }

function ensureGraph() {
  if (ctx) return ctx;
  const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
  if (!AC) return null;
  try { ctx = new AC({ latencyHint: 'interactive' }); } catch { return null; }
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 1;
  master.connect(ctx.destination);

  musicDuck = ctx.createGain();
  musicDuck.gain.value = duckDepth;
  musicDuck.connect(master);

  musicBus = ctx.createGain();
  musicBus.gain.value = 1;
  musicBus.connect(musicDuck);

  voiceBus = ctx.createGain();
  voiceBus.gain.value = 1.05;
  voiceBus.connect(master);

  uiBus = ctx.createGain();
  uiBus.gain.value = 0.78;
  uiBus.connect(master);

  ctx.addEventListener?.('statechange', () => {
    if (ctx.state === 'running') {
      for (const fn of unlockListeners) try { fn(); } catch { /* ignore */ }
    }
  });
  return ctx;
}

export function getAudio() {
  ensureGraph();
  return { ctx, master, musicDuck, musicBus, voiceBus, uiBus };
}

export function unlockAudio() {
  ensureGraph();
  if (!ctx) return null;
  if (ctx.state === 'suspended') {
    ctx.resume().then(() => {
      for (const fn of unlockListeners) try { fn(); } catch { /* ignore */ }
    }).catch(() => {});
  }
  return ctx;
}

export function onAudioUnlock(fn) {
  unlockListeners.add(fn);
  if (ctx && ctx.state === 'running') fn();
  return () => unlockListeners.delete(fn);
}

export function isAudioRunning() {
  return !!ctx && ctx.state === 'running';
}

export function isMuted() {
  return muted;
}

export function setMuted(v) {
  muted = !!v;
  try { localStorage.setItem('vm_muted', muted ? '1' : '0'); } catch { /* ignore */ }
  if (ctx && master) {
    const t = ctx.currentTime;
    master.gain.cancelScheduledValues(t);
    master.gain.setTargetAtTime(muted ? 0 : 1, t, 0.025);
  }
  for (const fn of muteListeners) try { fn(muted); } catch { /* ignore */ }
}

export function toggleMute() {
  setMuted(!muted);
  return muted;
}

export function onMuteChange(fn) {
  muteListeners.add(fn);
  return () => muteListeners.delete(fn);
}

/** Smoothly duck background music while voice acting / narration plays. */
export function setMusicDuck(speaking) {
  duckDepth = speaking ? 0.38 : 1.0;
  if (!ctx || !musicDuck) return;
  const t = ctx.currentTime;
  musicDuck.gain.cancelScheduledValues(t);
  musicDuck.gain.setTargetAtTime(duckDepth, t, speaking ? 0.08 : 0.28);
}

/** Fetch + decode an audio asset into an AudioBuffer (cached & deduplicated). Returns null on error. */
export function loadBuffer(url) {
  if (cache.has(url)) return cache.get(url);
  const c = ensureGraph();
  if (!c || typeof fetch !== 'function') return Promise.resolve(null);
  const p = fetch(url)
    .then((r) => (r.ok ? r.arrayBuffer() : null))
    .then((ab) => (ab ? c.decodeAudioData(ab) : null))
    .catch(() => null);
  cache.set(url, p);
  return p;
}

if (typeof window !== 'undefined') {
  const gesture = () => unlockAudio();
  window.addEventListener('pointerdown', gesture, { passive: true });
  window.addEventListener('keydown', gesture, { passive: true });
  // Build context lazily at boot so first keystroke never stalls compiling the audio graph
  ensureGraph();
}
