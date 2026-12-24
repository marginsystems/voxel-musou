// Full game audio engine (Arcade Edition v3):
//  · Studio Three Kingdoms music loops (ElevenLabs Music) cleanly crossfaded per flow screen:
//      title / select / loading → lobby.mp3 (guzheng + erhu + dizi, ZERO battle/breathing noise!)
//      prologue                 → prologue.mp3 (solemn guqin chronicle bed under Narrator voice)
//      battle                   → battle.mp3 (dynamic intensity-scaled Musou theme) + subtle valley wind ambience
//      result                   → victory.mp3 (heroic fanfare → warm epilogue bed) or gentle prologue bed on defeat
//  · Polished combat SFX (ElevenLabs Sound Generation) upgrading the instant procedural bank asynchronously:
//      crisp steel slashes, thrusts, spins, heavy cleaves, metallic impacts, clanks, bow twangs, dodges, landings,
//      Musou gong/flash/boom stingers, war horn, and reinforcement cheers.
//  · Zero passive crowd groaning or rhythmic breathing hiss; kiai & enemy grunts are strictly combat-triggered and
//    tightly gated so melee feels razor-sharp, tactile, and never fatiguing.
//  · Routes everything through the shared ctx.js master graph so Open Web Arcade's volume slider & 'M' mute hotkey
//    control music, SFX, voices, and UI cues seamlessly.
import { on } from '../core/events.js';
import { buildBank, bakeVoice, makeIR, noiseBuf } from './bank.js';
import { getAudio, isAudioRunning, loadBuffer, onAudioUnlock } from './ctx.js';

const rnd = (a, b) => a + (b - a) * Math.random();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const LEAD = { thrust: 7, slash: 9, spin: 11, heavy: 12 }, KIAI_LEAD = 7;
const kindOf = (w) => (w.heavy ? 'heavy' : w.shape === 'circle' ? 'spin' : w.shape === 'line' ? 'thrust' : 'slash');
const KIAI = {
  n1: [['ha', 'hah']], n2: [['sei', 'hah']], n3: [['toh', 'tah']], n4: [['hyah']], n5: [['sei', 'ha'], ['tah']], n6: [['seiya']],
  c1: [['hyah', 'haa']], c2: [['tah', 'toh']], c3: [['hah'], ['seiya']], c4: [['uora']], c5: [['haa']], c6: [['uora'], ['seiya']],
  dash: [['hyah']], jatk: [['ha', 'sei']], ja2: [['hah', 'tah']], ja3: [['seiya']], jc: [['haa']],
};
const VOICE_P = 0.42;             // crisp occasional martial kiai on light strikes, always on heavy finishers
const VOX = 0.48;                 // clean kiai level, never masking impacts or voiced story dialogue
const MIX = 0.68, POST = 0.92;
const SIDE = [0.35, 0.62, 0.5, 0.55], SIDE_MU = [0.28, 0.48, 0.55, 0.45];

const SFX_URLS = {
  slash: ['slash_0', 'slash_1', 'slash_2'],
  thrust: ['thrust_0', 'thrust_1'],
  spin: ['spin_0', 'spin_1'],
  heavy: ['heavy_0', 'heavy_1'],
  hit: ['hit_0', 'hit_1', 'hit_2', 'hit_3'],
  hitHeavy: ['hit_heavy_0', 'hit_heavy_1'],
  clank: ['clank_0', 'clank_1'],
  blow: ['blow_0'],
  twang: ['bow_light'],
  twangHeavy: ['bow_heavy'],
  dodge: ['dodge'],
  land: ['land'],
  ready: 'musou_ready',
  flash: 'musou_flash',
  boom: 'musou_boom',
  horn: 'war_horn',
  roar: 'army_cheer',
  amb: 'battle_amb',
};

const MUSIC_URLS = {
  lobby: './assets/audio/music/lobby.mp3',
  prologue: './assets/audio/music/prologue.mp3',
  battle: './assets/audio/music/battle.mp3',
  victory: './assets/audio/music/victory.mp3',
};

export function createAudio(game) {
  let ctx = null, master = null, musicBus = null;
  let mix, post, ceiling, sfx, vox, bedBus, bedDuck, revIn, live = 0;
  let underBus, sides = [];
  let muFrame = -1;
  let mu = null;
  let intensity = 0, lastT = performance.now(), drone = null;
  let flowState = 'title', paused = false;
  let ambSrc = null, ambGain = null;

  // Dynamic music state (smooth crossfade between lobby / prologue / battle / victory)
  let currentTrack = null;        // { id, src, gain, baseGain, loop }
  let wantTrack = 'lobby';
  let trackToken = 0;

  const last = new Map();
  const lastPick = new Map();
  const B = {};
  buildBank(B).catch((e) => console.warn('audio bank', e));

  // Asynchronously upgrade combat SFX + ambience with studio ElevenLabs recordings
  function loadStudioSfx() {
    for (const [key, spec] of Object.entries(SFX_URLS)) {
      if (Array.isArray(spec)) {
        Promise.all(spec.map((n) => loadBuffer(`./assets/audio/sfx/${n}.mp3`))).then((bufs) => {
          const valid = bufs.filter(Boolean);
          if (valid.length) B[key] = valid;
        });
      } else {
        loadBuffer(`./assets/audio/sfx/${spec}.mp3`).then((buf) => {
          if (buf) {
            B[key] = buf;
            if (key === 'amb') startAmbience();
          }
        });
      }
    }
  }

  // Officer combat kiai voice (baked once per distinct kit voice)
  const voices = new Map();
  let voiceKey = null;
  function useVoice() {
    const v = game.hero.kit.voice || {}, key = JSON.stringify(v);
    if (key === voiceKey) return;
    voiceKey = key;
    if (!voices.has(key)) voices.set(key, bakeVoice(v));
    voices.get(key).then((set) => { if (voiceKey === key) Object.assign(B, set); }, (e) => console.warn('audio voice', e));
  }
  useVoice();
  on('scenario', useVoice);

  function initGraph() {
    if (mix) return;
    const g = getAudio();
    ctx = g.ctx; master = g.master; musicBus = g.musicBus;
    if (!ctx || !master) return;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -6; comp.knee.value = 6; comp.ratio.value = 2; comp.attack.value = 0.025; comp.release.value = 0.12;
    const clip = ctx.createWaveShaper(), c = new Float32Array(2048);
    for (let i = 0; i < c.length; i++) {
      const x = i / (c.length - 1) * 2 - 1, a = Math.abs(x);
      c[i] = Math.sign(x) * (a < 0.7 ? a : 0.7 + 0.09 * Math.tanh((a - 0.7) / 0.09));
    }
    clip.curve = c; clip.oversample = '2x';
    mix = ctx.createGain(); mix.gain.value = MIX;
    post = ctx.createGain(); post.gain.value = POST;
    const eq = [['lowshelf', 140, 0.7, -3], ['peaking', 260, 1, -1], ['peaking', 560, 0.9, 1.8], ['peaking', 3600, 0.7, 2.4], ['highshelf', 12000, 0.7, -2.5]].map(([type, f, q, gn]) => {
      const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = gn; return b;
    });
    ceiling = clip;
    eq.reduce((n, b) => n.connect(b), mix).connect(comp).connect(post).connect(clip).connect(master);

    sfx = ctx.createGain(); sfx.connect(mix);
    sides = SIDE.map(() => ctx.createGain());
    underBus = ctx.createGain(); underBus.connect(sides[0]).connect(sfx);
    vox = ctx.createGain(); vox.gain.value = VOX; vox.connect(sides[2]).connect(mix);
    const rev = ctx.createConvolver(); rev.buffer = makeIR(ctx.sampleRate);
    revIn = ctx.createGain(); revIn.connect(rev); rev.connect(sides[3]).connect(mix);
    bedDuck = ctx.createGain(); bedDuck.connect(musicBus);
    bedBus = ctx.createGain(); bedBus.connect(sides[1]).connect(bedDuck);

    loadStudioSfx();
    // Preload lobby music first so it begins immediately on unlock
    loadBuffer(MUSIC_URLS.lobby);
    startAmbience();
  }
  initGraph();

  function startAmbience() {
    if (ambSrc || !ctx || !bedBus || !B.amb) return;
    const s = ctx.createBufferSource();
    s.buffer = B.amb; s.loop = true;
    const g = ctx.createGain();
    g.gain.value = 0;
    s.connect(g).connect(bedBus);
    s.start(ctx.currentTime + 0.03);
    ambSrc = s; ambGain = g;
  }

  function targetMusicGain(id) {
    if (paused) return id === 'battle' ? 0.16 : 0.22;
    if (id === 'lobby') return 0.46;
    if (id === 'prologue') return 0.40;
    if (id === 'victory') return 0.52;
    if (id === 'battle') {
      const b = 1 - Math.exp(-intensity / 55);
      return game.mode === 'tutorial' ? 0.32 + 0.12 * b : 0.34 + 0.26 * b;
    }
    return 0.4;
  }

  function fadeOutTrack(tr, fadeSec = 0.65) {
    if (!tr || !ctx) return;
    const t = ctx.currentTime;
    try {
      tr.gain.gain.cancelScheduledValues(t);
      tr.gain.gain.setValueAtTime(tr.gain.gain.value, t);
      tr.gain.gain.linearRampToValueAtTime(0.0001, t + fadeSec);
      tr.src.stop(t + fadeSec + 0.05);
    } catch { /* ignore */ }
  }

  function switchMusic(id, { loop = true, fade = 0.7 } = {}) {
    wantTrack = id;
    if (!ctx || !bedBus || !isAudioRunning()) return;
    if (currentTrack && currentTrack.id === id && currentTrack.loop === loop) return;
    const tok = ++trackToken;
    const prev = currentTrack;
    currentTrack = null;
    if (prev) fadeOutTrack(prev, fade);
    if (!id || !MUSIC_URLS[id]) return;

    loadBuffer(MUSIC_URLS[id]).then((buf) => {
      if (tok !== trackToken || !buf || !ctx || !bedBus || !isAudioRunning()) return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = loop;
      const g = ctx.createGain();
      const t = ctx.currentTime;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(targetMusicGain(id), t + fade);
      src.connect(g).connect(bedBus);
      src.start(t);
      currentTrack = { id, src, gain: g, loop };
    });
  }

  onAudioUnlock(() => {
    initGraph();
    if (!currentTrack && wantTrack) {
      switchMusic(wantTrack, { loop: wantTrack !== 'victory', fade: 0.9 });
    }
  });

  // Track game flow screens cleanly: lobby music on menus, chronicle on prologue, Musou battle theme ONLY in battle!
  on('flow', ({ state: st, ctx: fc }) => {
    flowState = st;
    if (st === 'battle') {
      paused = false;
      switchMusic('battle', { loop: true, fade: 0.55 });
    } else if (st === 'prologue') {
      if (ctx) { stopDrone(); undip(); }
      switchMusic('prologue', { loop: true, fade: 0.8 });
      loadBuffer(MUSIC_URLS.battle);              // preload battle music while reading prologue
    } else if (st === 'result') {
      if (ctx) { stopDrone(); undip(); }
      if (fc?.win) switchMusic('victory', { loop: false, fade: 0.5 });
      else switchMusic('prologue', { loop: true, fade: 0.8 });
    } else if (st === 'loading') {
      if (ctx) { stopDrone(); undip(); }
      loadBuffer(MUSIC_URLS.battle);
      if (fc?.mode === 'story' && !fc?.retry) loadBuffer(MUSIC_URLS.prologue);
      switchMusic('lobby', { loop: true, fade: 0.6 });
    } else {
      // title / select
      if (ctx) { stopDrone(); undip(); }
      switchMusic('lobby', { loop: true, fade: 0.8 });
    }
  });

  on('pause', ({ paused: p }) => {
    paused = !!p;
    if (paused && ctx) stopDrone(0.08);
  });

  const ok = () => isAudioRunning() && !!mix;
  const inBattle = () => ok() && flowState === 'battle' && !paused;

  function play(buf, { gain = 1, rate = 1, pan = 0, delay = 0, send = 0.10, bus = sfx, prio = 0 } = {}) {
    if (!buf || !ctx || !bus || (live > 52 && prio < 1)) return null;
    const t = ctx.currentTime + delay;
    const s = ctx.createBufferSource(); s.buffer = buf; s.playbackRate.value = rate;
    const g = ctx.createGain(); g.gain.value = gain;
    const p = ctx.createStereoPanner(); p.pan.value = clamp(pan, -1, 1);
    s.connect(g).connect(p).connect(bus);
    if (send && revIn) { const r = ctx.createGain(); r.gain.value = send; p.connect(r).connect(revIn); }
    live++; s.onended = () => { live--; };
    s.start(t);
    return s;
  }

  function pick(arr) {
    if (!Array.isArray(arr)) return arr;
    let i = Math.floor(Math.random() * arr.length);
    if (arr.length > 1 && i === lastPick.get(arr)) i = (i + 1) % arr.length;
    lastPick.set(arr, i);
    return arr[i];
  }
  function gate(key, ms) {
    const t = performance.now();
    if (t - (last.get(key) || -1e9) < ms) return false;
    last.set(key, t); return true;
  }
  function place(x, z) {
    const h = game.hero, yw = game.cam.yaw, dx = x - h.x, dz = z - h.z;
    const right = -dx * Math.cos(yw) + dz * Math.sin(yw);
    return { pan: clamp(right / 7, -0.8, 0.8), att: 1 / (1 + Math.max(0, Math.hypot(dx, dz) - 4) / 7) };
  }
  function side(n, musou, until = 0) {
    const t = ctx.currentTime, D = musou ? SIDE_MU : SIDE;
    const hold = until || (musou ? 0.025 : Math.min(0.09, 0.045 + 0.008 * (n - 1)));
    sides.forEach(({ gain: g }, i) => {
      ramp(g, [[0.004, D[i]]]);
      g.setValueAtTime(D[i], t + 0.004 + hold); g.setTargetAtTime(1, t + 0.004 + hold, musou ? 0.05 : 0.08);
    });
  }
  function duck(depth, hold, rel = 0.18) {
    ramp(bedDuck.gain, [[0.015, depth]]); bedDuck.gain.setTargetAtTime(1, ctx.currentTime + 0.015 + hold, rel);
  }

  // ---- swing cues: read the hero's move clock (read-only) every animation frame
  let seq = -1, seenT = -1;
  function cue(m, t) {
    m.hits.forEach((w, wi) => {
      const lead = LEAD[kindOf(w)], t0 = Math.max(0, w.f[0] - lead);
      if (t === t0) swing(m, w, wi, 0, Math.max(0, Math.min(lead, w.f[0]) - KIAI_LEAD) / 60);
      if (!w.every || w.every >= 99) return;
      const line = w.shape === 'line', step = line ? Math.max(w.every, 4) : Math.max(w.every * 2, 10), p0 = w.f[0] - 3;
      if (t > t0 + (line ? 6 : 18) && t <= w.f[1] - 3 && (t - p0) % step === 0) swing(m, w, wi, (t - p0) / step);
    });
  }
  function swing(m, w, wi, k, kiaiDelay = 0) {
    if (!inBattle()) return;
    const kind = B[kindOf(w)];
    play(pick(kind), { gain: k ? 0.28 : 0.78, rate: rnd(0.94, 1.06) * (k ? rnd(1, 1.1) : 1), pan: rnd(-0.12, 0.12), send: k ? 0.05 : 0.10, bus: underBus, prio: 1 });
    if (k) return;
    const lines = KIAI[m.id] && (KIAI[m.id][wi] || null);
    if (!lines || (!w.heavy && m.id[0] === 'n' && m.id !== 'n6' && Math.random() > VOICE_P)) return;
    if (B.kiai && gate('kiai', 240)) play(pick(B.kiai[pick(lines)]), { gain: w.heavy ? 0.75 : 0.52, rate: rnd(0.97, 1.03), send: 0.16, bus: vox, prio: 1, delay: kiaiDelay });
  }

  function frame() {
    requestAnimationFrame(frame);
    const now = performance.now(), dt = Math.min(0.1, (now - lastT) / 1000);
    lastT = now;
    if (!ok()) return;
    const t = ctx.currentTime;

    if (inBattle()) {
      musouFrame();
      const h = game.hero, m = h.state === 'attack' && h.move && h.kit.moves[h.move];
      if (m) {
        if (h.moveSeq !== seq) { seq = h.moveSeq; seenT = -1; }
        for (let f = seenT + 1; f <= h.moveT; f++) cue(m, f);
        seenT = Math.max(seenT, h.moveT);
      }
      intensity *= Math.exp(-dt / 2.2);
    } else {
      intensity *= Math.exp(-dt / 0.8);
    }

    // Smoothly track dynamic music gain & battle ambience (ambience is strictly silent outside battle!)
    if (currentTrack) {
      currentTrack.gain.gain.setTargetAtTime(targetMusicGain(currentTrack.id), t, 0.35);
    }
    if (ambGain) {
      const b = 1 - Math.exp(-intensity / 55);
      const wantAmb = inBattle() ? (0.09 + 0.07 * b) : 0;
      ambGain.gain.setTargetAtTime(wantAmb, t, 0.35);
    }
  }
  requestAnimationFrame(frame);

  on('attack:start', (e) => {
    const h = game.hero, m = h.kit.moves[e.move];
    seq = h.moveSeq; seenT = 0;
    if (inBattle() && m) cue(m, 0);
  });

  // ---- impacts
  on('hits', (e) => {
    if (!inBattle()) return;
    const n = e.count, { pan, att } = place(e.x, e.z);
    intensity += e.move === 'musou' ? n * 0.15 : n;
    if (e.move === 'musou') {
      if (game.frame === muFrame) return;
      muFrame = game.frame;
      const u = mu ? clamp((game.musou.t - mu.C) / (mu.F - mu.C), 0, 1) : 1, cr = 0.7 + 0.45 * u;
      if (!gate('muHit', 70)) {
        play(pick(B.hit), { gain: rnd(0.38, 0.48) * cr, rate: rnd(1.2, 1.45), pan: pan * 0.6 + rnd(-0.3, 0.3), send: 0.03 });
        return;
      }
      side(n, true, 0.05);
      play(pick(B.hit), { gain: 0.88 * cr, rate: rnd(1.02, 1.22), pan: pan * 0.6, send: 0.07, prio: 1 });
      if (n >= 4) play(pick(B.mass), { gain: 0.45 * cr, rate: rnd(1, 1.18), pan: pan * 0.6, send: 0.05 });
      return;
    }
    const h = game.hero, mv = e.move === h.move && h.kit.moves[h.move];
    const w = mv && mv.hits.find((q) => q.every && q.every < 99 && h.moveT >= q.f[0] && h.moveT <= q.f[1]);
    const more = !!w && h.moveT + w.every <= w.f[1], fin = !!w && !more && h.moveT > w.f[0];
    const train = !w ? 1 : fin ? 1.25 : h.moveT === w.f[0] && w.shape === 'circle' ? 0.65 : 0.9;
    const k = Math.min(1.35, 0.5 + Math.log2(n + 1) * 0.18) * train;
    side(n, false, more ? (w.every + e.hitstop) / 60 + 0.03 : 0);
    if (e.heavy) {
      play(pick(B.hitHeavy), { gain: 1.05 * k, rate: rnd(0.93, 1.06), pan: pan * 0.5, send: 0.24, prio: 1 });
      duck(0.45, 0.12 + e.hitstop / 60, 0.25);
      if (e.hitstop >= 5) play(pick(B.blow), { delay: e.hitstop / 60, gain: 0.52, pan: pan * 0.5, send: 0.18 });
    } else {
      play(pick(B.hit), { gain: 0.85 * k * (0.7 + 0.3 * att), rate: rnd(0.92, 1.12), pan, send: 0.10, prio: 1 });
      if (Math.random() < 0.35) play(pick(B.clank), { gain: 0.28 * k, rate: rnd(0.88, 1.18), pan: pan + rnd(-0.2, 0.2), send: 0.14 });
    }
    if (n >= 3 || fin) play(pick(B.mass), { gain: Math.min(0.7, 0.28 + n * 0.03) * (fin ? 1.25 : 1), rate: rnd(0.92, 1.1), pan: pan * 0.6, send: 0.08, prio: 1 });
    const g = Math.min(4, n - 1);
    for (let j = 0; j < g; j++) play(pick(B.crunch), { gain: rnd(0.2, 0.32), rate: rnd(0.85, 1.2), pan: pan + rnd(-0.4, 0.4), delay: 0.004 + j * rnd(0.003, 0.005), send: 0.05 });
  });

  // Tightly gated, subtle enemy hit/KO reactions (never a wall of annoying synth groans)
  on('hit', (e) => {
    if (!inBattle() || e.killed || e.move === 'musou' || Math.random() > 0.16 || !gate('grunt', 380)) return;
    const { pan, att } = place(e.x, e.z);
    play(pick(B.grunt), { gain: 0.22 * att, rate: rnd(0.92, 1.08), pan, delay: rnd(0.02, 0.05), send: 0.12, bus: vox });
  });
  on('ko', (e) => {
    if (!inBattle()) return;
    const { pan, att } = place(e.x, e.z);
    if (e.officer) { play(pick(B.officerCry), { gain: 0.5, pan, delay: 0.04, send: 0.22, bus: vox, prio: 1 }); return; }
    if (Math.random() > 0.26 || !gate('cry', 280)) return;
    play(pick(B.cry), { gain: rnd(0.22, 0.32) * att, rate: rnd(0.92, 1.08), pan, delay: rnd(0.03, 0.08), send: 0.18, bus: vox });
  });
  on('clash', (e) => {
    if (!inBattle() || !gate('clash', 260)) return;
    const { pan, att } = place(e.x, e.z);
    play(pick(B.clank), { gain: 0.18 * att, rate: rnd(0.88, 1.12), pan, send: 0.2 });
  });
  on('enemy:land', (e) => {
    if (!inBattle() || !gate('fall', e.bounce ? 140 : 100)) return;
    const { pan, att } = place(e.x, e.z);
    play(pick(B.fall), { gain: (e.bounce ? 0.15 : 0.24) * att, rate: rnd(0.88, 1.12) * (e.bounce ? 1.12 : 1), pan, send: 0.06, bus: underBus });
  });

  // ---- hero movement & damage
  on('dodge', () => inBattle() && play(pick(B.dodge), { gain: 0.65, rate: rnd(0.95, 1.05), send: 0.08, prio: 1 }));
  on('jump', () => {
    if (!inBattle()) return;
    play(pick(B.dodge), { gain: 0.34, rate: rnd(1.12, 1.25) });
    if (Math.random() < 0.35 && gate('hup', 350)) play(pick(B.hup), { gain: 0.32, bus: vox, send: 0.08 });
  });
  on('land', (e) => inBattle() && play(pick(B.land), { gain: e.hard ? 0.7 : 0.38, rate: rnd(0.95, 1.08), send: 0.06, prio: 1 }));
  on('hero:hurt', (e) => {
    if (!inBattle()) return;
    if (e.armored) { play(pick(B.clank), { gain: 0.45, rate: rnd(0.85, 1.05), send: 0.12 }); return; }
    play(pick(B.hit), { gain: 0.55, rate: rnd(0.78, 0.88), send: 0.08, prio: 1 });
    if (gate('hurtVox', 550)) play(pick(B.hurt), { gain: 0.48, bus: vox, delay: 0.02, send: 0.1, prio: 1 });
  });
  on('enemy:attack', (e) => {
    if (!inBattle() || !gate('eswing', 180)) return;
    const { pan, att } = place(e.x, e.z);
    play(pick(B.enemySwing), { gain: 0.26 * att, rate: rnd(0.88, 1.1), pan, send: 0.08, bus: underBus });
    if (e.officer && gate('egrunt', 450)) play(pick(B.grunt), { gain: 0.22 * att, rate: rnd(1.0, 1.15), pan, bus: vox, send: 0.12 });
  });

  // ---- bosses & pickups
  on('actor:strike', (e) => {
    if (!inBattle()) return;
    const { pan, att } = place(e.x, e.z);
    play(pick(B.hitHeavy), { gain: 1.0 * (0.6 + 0.4 * att), rate: rnd(0.68, 0.78), pan: pan * 0.6, send: 0.26, prio: 1 });
    play(pick(B.land), { gain: 0.8 * (0.6 + 0.4 * att), rate: rnd(0.6, 0.7), pan: pan * 0.6, send: 0.2, prio: 1 });
    if (e.kind === 'leap') play(pick(B.blow), { gain: 0.65, rate: 0.85, pan, send: 0.24 });
    duck(0.5, 0.15, 0.25);
  });
  on('actor:hit', (e) => { if (inBattle() && e.stagger) play(pick(B.clank), { gain: 0.75, rate: 0.75, send: 0.18, prio: 1 }); });
  on('pickup', () => inBattle() && play(B.ready, { gain: 0.42, rate: 1.35, send: 0.2, prio: 1 }));

  // ---- Musou
  on('musou:ready', () => inBattle() && play(B.ready, { gain: 0.55, send: 0.22, prio: 1 }));
  function undip() {
    if (!sfx || !vox || !post) return;
    for (const [bus, v] of [[sfx, 1], [vox, VOX], [post, POST]]) ramp(bus.gain, [[0.004, v]]);
  }
  function stopDrone(fade = 0) {
    if (!drone) return;
    const t = ctx.currentTime;
    if (fade && mu && mu.g) for (const p of [mu.g.g, mu.g.rg]) { p.cancelScheduledValues(t); p.setTargetAtTime(0, t, fade / 3); }
    for (const n of drone) try { n.stop(t + fade); } catch { /* ignore */ }
    drone = null;
  }
  function ramp(g, pts) {
    const t = ctx.currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t);
    for (const [dt, v] of pts) g.linearRampToValueAtTime(v, t + dt);
  }
  on('musou:start', (e) => {
    if (!inBattle()) return;
    mu = { A: e.activation, C: e.contact, F: e.burstAt, inhaled: false, hushed: false, spins: 0, g: null };
    play(B.flash, { gain: 0.85, send: 0.3, prio: 1 });
    play(B.musouKiai, { gain: 0.82, delay: 0.06, bus: vox, send: 0.25, prio: 1 });
    ramp(bedDuck.gain, [[0.02, 0.28]]);
    stopDrone();
    const t = ctx.currentTime, g = ctx.createGain(), lp = ctx.createBiquadFilter(), trem = ctx.createGain();
    g.gain.value = 0; lp.type = 'lowpass'; lp.Q.value = 3; lp.frequency.value = 200; trem.gain.value = 0.7;
    const nodes = [55, 55.4, 82.6, 110.3].map((f) => { const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f; o.connect(lp); return o; });
    const lfo = ctx.createOscillator(); lfo.frequency.value = 6;
    const lg = ctx.createGain(); lg.gain.value = 0.3; lfo.connect(lg).connect(trem.gain);
    lp.connect(trem).connect(g).connect(mix); g.connect(revIn);
    const rbp = ctx.createBiquadFilter(); rbp.type = 'bandpass'; rbp.Q.value = 1.5; rbp.frequency.value = 400;
    const rg = ctx.createGain(); rg.gain.value = 0;
    const rn = ctx.createBufferSource(); rn.buffer = noiseBuf(); rn.loop = true;
    rn.connect(rbp).connect(rg).connect(ceiling);
    for (const n of [...nodes, lfo, rn]) n.start(t);
    drone = [...nodes, lfo, rn];
    mu.g = { g: g.gain, lp: lp.frequency, lfo: lfo.frequency, rg: rg.gain, rbp: rbp.frequency };
  });
  function musouFrame() {
    const M = game.musou;
    if (!mu || !M.active) return;
    const t = M.t, now = ctx.currentTime, set = (p, v, tau = 0.03) => p.setTargetAtTime(v, now, tau);
    if (!mu.hushed && t >= mu.A) {
      mu.hushed = true;
      ramp(bedDuck.gain, [[0.35, 0.08]]);
      for (const bus of [sfx, vox]) ramp(bus.gain, [[0.3, (bus === vox ? VOX : 1) * 0.32]]);
    }
    if (drone && mu.g && t < mu.C) {
      const u = Math.max(0, (t - (mu.C - 33)) / 33), q = u * u;
      set(mu.g.g, t < mu.A ? 0.014 * t / mu.A : 0.016 + 0.11 * q);
      set(mu.g.lp, t < mu.A ? 200 + 500 * t / mu.A : 1100 * (5000 / 1100) ** u);
      set(mu.g.lfo, 6 + 12 * t / mu.C, 0.1);
      set(mu.g.rg, 0.24 * q); set(mu.g.rbp, 400 * (7000 / 400) ** u);
    }
    for (const [k, df, gv] of [[0, 28, 0.5], [1, 14, 0.65]]) {
      if (mu.spins === k && t >= mu.F - df) { mu.spins++; play(pick(B.spin), { gain: gv, rate: rnd(0.9, 0.98), send: 0.2, bus: underBus, prio: 1 }); }
    }
  }
  on('musou:hit', (e) => {
    if (!inBattle()) return;
    if (e.stage === 'contact') {
      stopDrone(0.06);
      for (const bus of [sfx, vox]) ramp(bus.gain, [[0.004, bus === vox ? VOX : 1]]);
      ramp(bedDuck.gain, [[0.01, 0.22], [0.4, 0.34]]);
      play(pick(B.hitHeavy), { gain: 0.95, rate: rnd(0.95, 1.02), send: 0.25, prio: 1 });
      play(pick(B.blow), { gain: 0.55, delay: 0.05, send: 0.2, prio: 1 });
      if (B.kiai) play(pick(B.kiai.hyah), { gain: 0.68, bus: vox, send: 0.2, prio: 1 });
      return;
    }
    if (e.stage === 'rush' && gate('muSwing', 130)) play(pick(B.thrust), { gain: 0.18, rate: rnd(1.0, 1.15), pan: rnd(-0.2, 0.2), send: 0.08, bus: underBus, prio: 1 });
    if (mu && !mu.inhaled && e.stage !== 'wave' && e.n >= mu.F - mu.C - 9) {
      mu.inhaled = true;
      ramp(post.gain, [[0.1, POST * 0.22], [0.4, POST * 0.22], [0.45, POST]]);
    }
    if (B.kiai && e.stage === 'rush' && gate('muKiai', 320)) play(pick(B.kiai[Math.random() < 0.5 ? 'ha' : 'tah']), { gain: 0.45, rate: rnd(1.0, 1.08), bus: vox, send: 0.16 });
  });
  on('musou:burst', (e) => {
    if (!inBattle()) return;
    stopDrone(); undip();
    play(B.boom, { gain: 1.15, send: 0.35, prio: 1 });
    if (B.kiai) play(pick(B.kiai.seiya), { gain: 0.65, bus: vox, send: 0.25, prio: 1 });
    duck(0.38, 0.6, 0.6);
  });
  on('crowd:wave', (e) => {
    if (!inBattle() || !gate('waveHorn', 4500)) return;
    const { pan } = place(e.x, e.z);
    play(B.horn, { gain: 0.36, pan: pan * 0.6, send: 0.35 });
    if (B.roar) play(B.roar, { gain: 0.34, pan: pan * 0.5, delay: 0.55, send: 0.3 });
  });
  on('scenario', () => { if (ctx) { stopDrone(); undip(); } intensity = 0; seq = -1; mu = null; muFrame = -1; });

  // ---- bow (Huang Zhong)
  on('arrow:fire', (e) => {
    if (!inBattle() || !gate('bow', e.move === 'musou' && !e.big ? 45 : 30)) return;
    const { pan } = place(e.x, e.z), heavy = e.heavy || e.big > 0;
    play(pick(heavy ? B.twangHeavy : B.twang), { gain: heavy ? 0.85 : 0.7, rate: rnd(0.95, 1.06), pan: pan * 0.5, prio: 1 });
    play(pick(e.big > 1 ? B.heavy : B.thrust), { gain: e.big > 1 ? 0.8 : heavy ? 0.42 : 0.26, rate: e.big > 1 ? rnd(0.75, 0.85) : rnd(1.25, 1.48), pan: pan * 0.5, send: 0.08, bus: underBus, prio: 1 });
    if (e.fire) play(pick(B.crunch), { gain: 0.24, rate: rnd(1.4, 1.8), pan: pan * 0.5, delay: 0.02, send: 0.08 });
    if (e.heavy && e.move !== 'musou' && B.kiai && gate('bowKiai', 480)) play(pick(B.kiai[Math.random() < 0.5 ? 'haa' : 'hyah']), { gain: 0.55, rate: rnd(0.86, 0.92), bus: vox, send: 0.16, prio: 1 });
  });
  on('arrow:burst', (e) => {
    if (!inBattle() || !gate('burst', 60)) return;
    const { pan, att } = place(e.x, e.z), big = e.r > 3;
    play(pick(B.hitHeavy), { gain: (big ? 0.95 : 0.42) * (0.5 + 0.5 * att), rate: big ? rnd(0.75, 0.85) : rnd(1.1, 1.3), pan: pan * 0.7, send: big ? 0.28 : 0.1, prio: big ? 1 : 0 });
    if (big) play(pick(B.blow), { gain: 0.55, delay: 0.05, pan: pan * 0.6, send: 0.24 });
    if (e.fire) play(pick(B.mass), { gain: big ? 0.45 : 0.18, rate: rnd(1.2, 1.45), pan: pan * 0.7, delay: 0.03, send: 0.12 });
  });
  on('arrow:headshot', (e) => {
    if (!inBattle()) return;
    const { pan } = place(e.x, e.z);
    play(pick(B.clank), { gain: 0.75, rate: rnd(1.22, 1.38), pan, send: 0.24, prio: 1 });
    if (B.ready) play(B.ready, { gain: 0.32, rate: 1.45, pan, send: 0.22 });
  });
}
