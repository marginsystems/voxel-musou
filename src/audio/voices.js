// Voiced dialogue, prologue narration, officer intros & epilogues (ElevenLabs studio cast).
// Reads assets/audio/manifest.json lazily and decodes/plays clips through the shared WebAudio voiceBus
// with smooth music ducking and zero-click cancellation.
import { getAudio, isAudioRunning, loadBuffer, setMusicDuck, unlockAudio } from './ctx.js';

let manifest = null;
let byText = null;
let manifestPromise = null;

function norm(text) {
  return String(text || '').trim().replace(/\s+/g, ' ');
}

export function loadVoiceManifest() {
  if (manifestPromise) return manifestPromise;
  if (typeof fetch !== 'function') return Promise.resolve({});
  manifestPromise = fetch('./assets/audio/manifest.json')
    .then((r) => (r.ok ? r.json() : {}))
    .then((m) => {
      manifest = m || {};
      byText = new Map();
      for (const [k, v] of Object.entries(manifest)) {
        const sep = k.indexOf('|');
        if (sep >= 0) {
          const txt = k.slice(sep + 1);
          if (!byText.has(txt)) byText.set(txt, v);
        }
      }
      return manifest;
    })
    .catch(() => { manifest = {}; byText = new Map(); return manifest; });
  return manifestPromise;
}

function resolveEntry(who, en) {
  if (!manifest || !en) return null;
  const t = norm(en);
  if (who) {
    const exact = manifest[`${who}|${t}`];
    if (exact) return exact;
  }
  return byText?.get(t) || null;
}

/** Synchronous duration in seconds if manifest is loaded, else 0. */
export function voiceDuration(who, en) {
  return resolveEntry(who, en)?.d || 0;
}

/** Background-prefetch a list of [who, en] pairs so upcoming story beats play with zero latency. */
export function preloadVoices(pairs) {
  loadVoiceManifest().then(() => {
    for (const [who, en] of pairs) {
      const e = resolveEntry(who, en);
      if (e?.f) loadBuffer(`./${e.f}`);
    }
  });
}

let activeSrc = null;
let activeGain = null;
let activeToken = 0;

/** Cancel any currently playing voice line cleanly (18 ms fade-out, no pop). */
export function stopVoice() {
  activeToken++;
  setMusicDuck(false);
  if (activeSrc) {
    const s = activeSrc, g = activeGain;
    activeSrc = null; activeGain = null;
    try {
      const { ctx } = getAudio();
      if (ctx && g) {
        const t = ctx.currentTime;
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(g.gain.value, t);
        g.gain.linearRampToValueAtTime(0.0001, t + 0.02);
        s.stop(t + 0.025);
      } else {
        s.stop();
      }
    } catch { /* ignore already stopped */ }
  }
}

/**
 * Play a voiced line for (who, en). Automatically cancels previous line, ducks music while speaking,
 * and invokes onEnd() when playback finishes (or immediately if unavailable/blocked).
 * Returns a cancel function.
 */
export function speak(who, en, { gain = 1.0, duck = true, onStart, onEnd } = {}) {
  stopVoice();
  const tok = activeToken;
  let finished = false;
  const done = (played = false) => {
    if (finished) return;
    finished = true;
    if (tok === activeToken) {
      activeSrc = null; activeGain = null;
      if (duck) setMusicDuck(false);
    }
    onEnd?.(played);
  };

  if (!en) { done(false); return () => {}; }

  loadVoiceManifest().then(() => {
    if (tok !== activeToken) return;
    const entry = resolveEntry(who, en);
    if (!entry?.f) { done(false); return; }
    return loadBuffer(`./${entry.f}`).then((buf) => {
      if (tok !== activeToken) return;
      if (!buf) { done(false); return; }
      unlockAudio();
      const { ctx, voiceBus } = getAudio();
      if (!ctx || !voiceBus || !isAudioRunning()) { done(false); return; }

      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(g).connect(voiceBus);
      activeSrc = src;
      activeGain = g;
      if (duck) setMusicDuck(true);
      onStart?.(buf.duration);
      src.onended = () => done(true);
      src.start(ctx.currentTime + 0.01);
    });
  }).catch(() => done(false));

  return () => { if (tok === activeToken) stopVoice(); };
}

// Kick off manifest fetch right away in the browser (tiny 36 KB JSON)
if (typeof window !== 'undefined') loadVoiceManifest();
