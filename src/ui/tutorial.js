// Interactive Combat Tutorial (演武入門): 6-step hands-on drill teaching movement, J light combo chains,
// K charge finishers (J→K and J→J→K / J→J→J→K), dodge/jump, and Musou unleash — styled in Voxel Musou's
// native ink-wash + brush calligraphy language.
import { on, emit } from '../core/events.js';
import { ST } from '../crowd/crowd.js';
import { createNav, sfx, inkWipe } from './menu.js';
import { markTutorialDone } from '../core/progress.js';

const STEPS = [
  {
    id: 'move',
    zh: '移動與視角',
    en: 'MOVE & LOOK',
    keys: '<span class="kb"><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> <em>or Arrows</em> · <kbd>Q</kbd><kbd>E</kbd> <em>/ Mouse</em></span><span class="tp"><kbd>Left thumb</kbd> <em>move</em> · <kbd>Right thumb</kbd> <em>look</em></span>',
    desc: 'Run across the training yard to get a feel for movement. <span class="kb">Click the field to steer the camera with your mouse, or use Q / E.</span><span class="tp">Hold the left side to run, drag the right side to look around.</span>',
  },
  {
    id: 'light',
    zh: '連續攻擊',
    en: 'LIGHT COMBO CHAIN',
    keys: '<kbd data-t="Light">J</kbd> → <kbd data-t="Light">J</kbd> → <kbd data-t="Light">J</kbd> <em class="kb">or Left Click × 3</em>',
    desc: '<span class="kb">J</span><span class="tp">Light</span> is your fast attack. Tap it rhythmically to chain up to 6 strikes in a row.',
  },
  {
    id: 'charge2',
    zh: '蓄力連擊',
    en: 'CHARGE FINISHER (C2)',
    keys: '<kbd data-t="Light">J</kbd> → <kbd data-t="Charge">K</kbd> <em class="kb">or Left Click → Right Click</em>',
    desc: '<span class="kb">K is your Heavy Charge Finisher. Tap J once, then press K</span><span class="tp">Charge is your heavy finisher. Tap Light once, then Charge</span> mid-combo to launch enemies skyward!',
  },
  {
    id: 'charge4',
    zh: '蓄力重擊',
    en: 'CROWD-CLEAR FINISHER (C3 / C4)',
    keys: '<kbd data-t="Light">J</kbd> → <kbd data-t="Light">J</kbd> → <kbd data-t="Charge">K</kbd> <em>or</em> <kbd data-t="Light">J</kbd>×3 → <kbd data-t="Charge">K</kbd>',
    desc: 'More <span class="kb">J hits before K</span><span class="tp">Light hits before Charge</span> unlock heavier finishers! Chain 2 or 3 light strikes into <span class="kb">K</span><span class="tp">Charge</span> for a wide shockwave.',
  },
  {
    id: 'evade',
    zh: '閃避與跳躍',
    en: 'DODGE & JUMP',
    keys: '<kbd data-t="Dodge">L</kbd> <span class="kb">/ <kbd>Shift</kbd> <em>Dodge</em></span> · <kbd data-t="Jump">Space</kbd> <em class="kb">Jump</em>',
    desc: 'Dodge-roll cancels attack recovery and slips through enemy blows. Jump lets you strike airborne foes.',
  },
  {
    id: 'musou',
    zh: '無雙亂舞',
    en: 'UNLEASH MUSOU',
    keys: '<kbd data-t="Musou">I</kbd> <em>when the gold gauge is full</em>',
    desc: 'Your Musou gauge is charged! Walk up to the squad and press <span class="kb">I</span><span class="tp">Musou</span> to unleash an invincible Musou storm.',
  },
];

export function createTutorial(hudRoot, doneRoot, game, flow) {
  const card = document.createElement('div');
  card.className = 'h-tut';
  card.hidden = true;
  hudRoot.appendChild(card);

  doneRoot.innerHTML = `<div class="td-box">
    <div class="td-head"><i class="td-seal">演武</i><div><small>TRAINING COMPLETE</small><h2>演武完成</h2></div></div>
    <p class="td-msg">You now know the full Musou rhythm: build chains with <kbd data-t="Light">J</kbd>, branch into heavy Charge Finishers with <kbd data-t="Charge">K</kbd>, roll through danger with <kbd data-t="Dodge">L</kbd>, and clear armies with <kbd data-t="Musou">I</kbd>.</p>
    <ul class="td-recap">
      <li><kbd data-t="Light">J</kbd><b>Light Chain</b><span>Tap 1–6× for fast combos</span></li>
      <li><kbd data-t="Light">J</kbd>+<kbd data-t="Charge">K</kbd><b>Charge Finishers</b><span>C2 Launch · C3 Flurry · C4 Sweep</span></li>
      <li><kbd data-t="Dodge">L</kbd>/<kbd data-t="Jump">Space</kbd><b>Evade &amp; Air</b><span>I-frame dodge roll &amp; jump</span></li>
      <li><kbd data-t="Musou">I</kbd><b>Musou Storm</b><span>Spend 1 full gold bar</span></li>
    </ul>
    <div class="td-btns">
      <button data-act="story" class="prim">出陣<small>Story · Ch. I</small></button>
      <button data-act="trial">千人斬<small>1,000-KO Trial</small></button>
      <button data-act="stay" class="sub">繼續演武<small>Keep Practicing</small></button>
    </div>
    <p class="td-foot kb"><kbd>←</kbd><kbd>→</kbd> Select · <kbd>Enter</kbd> Confirm · <kbd>Esc</kbd> Keep Practicing</p>
  </div>`;

  let onMode = false;
  let stepIdx = 0;
  let clearedF = -1;       // sim frame when current step was cleared (0.9s celebrate before advancing)
  let freePractice = false;
  let modalOpen = false;
  let waitingMusouEnd = false;
  let musouStartF = -1;

  // Per-step tracking
  let prevX = 0, prevZ = 0, distMoved = 0;
  let lightDepth = 0;
  let hintText = '';
  let hintUntilF = -1;
  let didDodge = false, didJump = false;

  // the key for a keyboard, the button's name for a finger (index.html shows one of the two)
  const both = (key, btn) => `<span class="kb">${key}</span><span class="tp">${btn}</span>`;
  const J = both('J', 'Light'), K = both('K', 'Charge');
  const setHint = (msg, dur = 160) => {
    hintText = msg;
    hintUntilF = game.frame + dur;
    renderCard();
  };

  function spawnMusouSquad() {
    const h = game.hero, c = game.crowd;
    let near = 0;
    for (let i = 0; i < c.grunts; i++) {
      if (c.st[i] === ST.OFF || c.st[i] === ST.DEAD) continue;
      if (Math.hypot(c.x[i] - h.x, c.z[i] - h.z) < 12) near++;
    }
    if (near < 10) {
      c.spawnSquad({ x: h.x + Math.sin(h.yaw) * 6.5, z: h.z + Math.cos(h.yaw) * 6.5, n: 16, cols: 4 });
    }
  }

  function enterStep(idx) {
    stepIdx = idx;
    clearedF = -1;
    waitingMusouEnd = false;
    musouStartF = -1;
    lightDepth = 0;
    hintText = '';
    hintUntilF = -1;
    didDodge = false;
    didJump = false;
    prevX = game.hero.x;
    prevZ = game.hero.z;
    distMoved = 0;

    if (STEPS[stepIdx]?.id === 'musou') {
      game.hero.musou = game.hero.musouMax;
      emit('musou:ready', {});
      spawnMusouSquad();
    }
    renderCard();
  }

  function completeCurrentStep() {
    if (!onMode || freePractice || clearedF >= 0) return;
    clearedF = game.frame;
    sfx('ok');
    renderCard();
  }

  function openModal() {
    if (modalOpen) return;
    modalOpen = true;
    markTutorialDone();
    try { document.exitPointerLock?.(); } catch { /* ignore */ }
    doneRoot.hidden = false;
    sfx('stamp');
    const btns = [...doneRoot.querySelectorAll('button')];
    btns[0]?.focus({ preventScroll: true });
    nav.start();
  }

  function closeModal() {
    if (!modalOpen) return;
    modalOpen = false;
    doneRoot.hidden = true;
    nav.stop();
  }

  const leaveTo = (fn) => {
    closeModal();
    inkWipe(fn);
  };

  doneRoot.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !modalOpen) return;
    const act = b.dataset.act;
    sfx('ok');
    if (act === 'story') leaveTo(() => flow.go('select', { mode: 'story', ch: 'hulao', map: 'hulao' }));
    else if (act === 'trial') leaveTo(() => flow.go('loading', { mode: 'trial', ch: 'slay', char: 'zhaoyun' }));
    else {
      freePractice = true;
      closeModal();
      renderCard();
    }
  });

  const nav = createNav({
    move: (d) => {
      const bs = [...doneRoot.querySelectorAll('button')];
      const i = bs.indexOf(document.activeElement);
      bs[(i + d + bs.length) % bs.length]?.focus();
      sfx('move');
    },
    ok: () => (doneRoot.querySelector('button:focus') || doneRoot.querySelector('button'))?.click(),
    back: () => {
      sfx('back');
      freePractice = true;
      closeModal();
      renderCard();
    },
  });

  function renderCard() {
    if (!onMode) { card.hidden = true; return; }
    card.hidden = false;
    if (freePractice) {
      card.className = 'h-tut practice';
      card.innerHTML = `<div class="ht-top"><i class="ht-tag">演武完成</i><span class="ht-step">FREE PRACTICE</span></div>
        <p class="ht-desc">Try every combo freely — press <span class="kb"><kbd>Esc</kbd></span><span class="tp">the pause button</span> anytime to pause, restart, or head into Story &amp; Trials.</p>`;
      return;
    }
    const st = STEPS[stepIdx];
    if (!st) return;
    const done = clearedF >= 0;
    card.className = `h-tut${done ? ' ok' : ''}`;

    let statusHtml = '';
    if (done) {
      statusHtml = `<div class="ht-ok">✓ 完成 · NICE!</div>`;
    } else if (st.id === 'move') {
      const pct = Math.min(100, Math.round((distMoved / 4.2) * 100));
      statusHtml = `<div class="ht-prog"><span>Movement</span><b>${pct}%</b><div class="ht-bar"><i style="transform:scaleX(${(pct / 100).toFixed(2)})"></i></div></div>`;
    } else if (st.id === 'light') {
      statusHtml = `<div class="ht-pips">${[1, 2, 3].map((k) => `<span class="${lightDepth >= k ? 'lit' : ''}">J · ${k}</span>`).join('')}</div>`;
    } else if (st.id === 'charge2') {
      statusHtml = `<div class="ht-pips"><span class="${lightDepth >= 1 ? 'lit' : ''}">1. Tap J</span><span class="arr">→</span><span class="${lightDepth >= 1 ? 'cue' : ''}">2. Press K!</span></div>`;
    } else if (st.id === 'charge4') {
      statusHtml = `<div class="ht-pips"><span class="${lightDepth >= 1 ? 'lit' : ''}">J</span><span class="${lightDepth >= 2 ? 'lit' : ''}">J</span><span class="arr">→</span><span class="${lightDepth >= 2 ? 'cue' : ''}">Press K!</span></div>`;
    } else if (st.id === 'evade') {
      statusHtml = `<div class="ht-pips"><span class="${didDodge ? 'lit' : ''}">${didDodge ? '✓ ' : ''}Dodge (L / Shift)</span><span class="${didJump ? 'lit' : ''}">${didJump ? '✓ ' : ''}Jump (Space)</span></div>`;
    } else if (st.id === 'musou') {
      statusHtml = `<div class="ht-pips"><span class="cue">${waitingMusouEnd ? '★ MUSOU UNLEASHED!' : 'Gauge Full — Press I!'}</span></div>`;
    }

    const hintHtml = (!done && hintText && game.frame <= hintUntilF) ? `<p class="ht-nudge">${hintText}</p>` : '';
    const dots = STEPS.map((_, i) => `<i class="${i < stepIdx || (i === stepIdx && done) ? 'f' : i === stepIdx ? 'c' : ''}"></i>`).join('');

    card.innerHTML = `
      <div class="ht-top">
        <i class="ht-tag">演武入門</i>
        <span class="ht-step">STEP ${stepIdx + 1} / ${STEPS.length}</span>
        <span class="ht-dots">${dots}</span>
      </div>
      <h3 class="ht-title">${st.zh}<small>${st.en}</small></h3>
      <div class="ht-keys">${st.keys}</div>
      <p class="ht-desc">${st.desc}</p>
      ${statusHtml}
      ${hintHtml}
      <div class="ht-skip kb"><kbd>Esc</kbd> Pause / Exit Training</div>`;
  }

  // ---- Event hooks
  on('scenario', ({ mode }) => {
    closeModal();
    onMode = mode === 'tutorial';
    freePractice = false;
    if (onMode) enterStep(0);
    else card.hidden = true;
  });

  on('flow', ({ state }) => {
    if (state !== 'battle') closeModal();
  });

  on('attack:start', (e) => {
    if (!onMode || freePractice || clearedF >= 0) return;
    const st = STEPS[stepIdx];
    if (!st) return;
    const m = e.move;
    const nMatch = /^n([1-6])$/.exec(m);
    const cMatch = /^c([1-6])$/.exec(m);
    if (nMatch) {
      lightDepth = Number(nMatch[1]);
      if (st.id === 'light') {
        renderCard();
        if (lightDepth >= 3) completeCurrentStep();
      } else if (st.id === 'charge2' || st.id === 'charge4') {
        renderCard();
      }
    } else if (cMatch) {
      const cn = Number(cMatch[1]);
      if (st.id === 'charge2') {
        if (cn >= 2) completeCurrentStep();
        else setHint(`Neutral ${K} fires C1! Tap ${J} once first, then press ${K} right after.`);
      } else if (st.id === 'charge4') {
        if (cn >= 3) completeCurrentStep();
        else if (cn === 2) setHint(`That was ${J} → ${K} (C2)! Tap ${J} twice (or 3×), then press ${K}.`);
        else setHint(`Tap ${J} two or three times first, then press ${K} for a big finisher!`);
      }
    }
  });

  on('dodge', () => {
    if (!onMode || freePractice || clearedF >= 0) return;
    if (STEPS[stepIdx]?.id === 'evade' && !didDodge) {
      didDodge = true;
      if (didDodge && didJump) completeCurrentStep();
      else { sfx('move'); renderCard(); }
    }
  });

  on('jump', () => {
    if (!onMode || freePractice || clearedF >= 0) return;
    if (STEPS[stepIdx]?.id === 'evade' && !didJump) {
      didJump = true;
      if (didDodge && didJump) completeCurrentStep();
      else { sfx('move'); renderCard(); }
    }
  });

  on('musou:start', () => {
    if (!onMode || freePractice || clearedF >= 0) return;
    if (STEPS[stepIdx]?.id === 'musou' && !waitingMusouEnd) {
      waitingMusouEnd = true;
      musouStartF = game.frame;
      sfx('ok');
      renderCard();
    }
  });

  on('musou:end', () => {
    if (!onMode || freePractice) return;
    if (STEPS[stepIdx]?.id === 'musou' && waitingMusouEnd) {
      waitingMusouEnd = false;
      clearedF = game.frame;
      renderCard();
      setTimeout(() => { if (onMode && !freePractice) openModal(); }, 450);
    }
  });

  let lastMoveRender = 0;

  return {
    active: () => onMode,
    modalOpen: () => modalOpen,
    closeModal,
    update() {
      if (!onMode || freePractice || modalOpen) return;
      const h = game.hero;
      const st = STEPS[stepIdx];
      if (!st) return;

      // Reset live chain pips once hero returns to neutral stance
      if ((st.id === 'light' || st.id === 'charge2' || st.id === 'charge4') && lightDepth > 0 && !h.move && clearedF < 0) {
        lightDepth = 0;
        renderCard();
      }
      if (hintText && game.frame > hintUntilF) {
        hintText = '';
        renderCard();
      }

      // Advance to next step after brief celebration beat
      if (clearedF >= 0 && st.id !== 'musou') {
        if (game.frame - clearedF >= 55) enterStep(stepIdx + 1);
        return;
      }

      // Step 0: track walking distance
      if (st.id === 'move') {
        const d = Math.hypot(h.x - prevX, h.z - prevZ);
        prevX = h.x; prevZ = h.z;
        if (d < 4) distMoved += d;
        if (distMoved >= 4.2) completeCurrentStep();
        else if (game.frame - lastMoveRender >= 6) { lastMoveRender = game.frame; renderCard(); }
      }

      // Step 5: keep Musou topped up until unleashed; safety timeout if musou:end doesn't arrive
      if (st.id === 'musou') {
        if (!waitingMusouEnd && h.musou < h.musouMax) h.musou = h.musouMax;
        if (waitingMusouEnd && game.frame - musouStartF > 260) {
          waitingMusouEnd = false;
          clearedF = game.frame;
          openModal();
        }
      }
    },
  };
}
