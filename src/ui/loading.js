// Loading card (#loading, ui lane). 出陣 on the select screen ink-wipes into this card (so does 再戰 on the result), then
// main.js deploy() sets the battle up for the chosen officer under it — kit views built, every material compiled, a few
// frames rendered — and ink-wipes on into the prologue (story) or the battle (free / retry). So the field is never seen
// with the wrong officer and the first battle frames don't stall on shader compiles.
// Layout (DW loading card): the officer's key art full-bleed (ctx.art: the select stage's key-art still, main.js snapArt)
// with a slow push-in and rising embers, an ink band on the left with the chapter band, brush name + red seal, the intro
// line; a tip (心得) and a gold brush-stroke progress bar with the current set-up stage along the bottom. No art (dev
// entry): the plain background.
// ctx in: { mode ('story' | 'trial' | 'free'), ch, char, art? }. main.js drives progress(p, zh?, en?) and ready(); nothing here touches the sim.
import { CHARS } from '../chars/index.js';
import { replay } from './menu.js';
import { difficulty } from '../core/difficulty.js';
import { chapter } from '../story/chapters.js';
import { preloadVoices } from '../audio/voices.js';
import { touching } from '../core/touch.js';

/** [zh, en] band label for a flow ctx: the chapter (story), the trial, or the battlefield (free: the chapter ctx.ch's
 *  field). */
export function modeLabel(c) {
  if (c.mode === 'tutorial') return ['演武入門', 'Training Grounds'];
  const { CH } = chapter(c.ch);
  return c.mode === 'free' ? [`自由演武「${CH.title.zh}」`, `Free battle · ${CH.title.en}`]
    : [`${CH.num.zh}「${CH.title.zh}」`, `${c.mode === 'story' ? 'Story' : 'Trial'} · ${CH.title.en}`];
}
// [zh, en, char id | undefined = any officer] — keep in step with the controls table (title.js CONTROLS)
const TIPS = [
  ['連按 J 打出完整連擊，連擊中按 K 接蓄力技。', 'Tap J for the full combo; press K mid-combo for a charge attack.'],
  ['無雙槽滿時按 I，發動無雙亂舞。', 'When the gold gauge is full, press I to unleash your Musou.'],
  ['按 L 或 Shift 閃避，翻滾瞬間刀槍不入。', 'L or Shift dodges; the roll slips through a blow.'],
  ['按 R 視角回正，或鎖定最近的敵將。', 'R recenters the camera behind you, or onto the nearest officer.'],
  ['點擊戰場以滑鼠轉動視角，Q / E 亦可轉動鏡頭。', 'Click the field to steer the camera with the mouse; Q / E turn it too.'],
  ['長按 K 拉弓瞄準（站立或奔跑皆可），放開即射；滿弓可貫穿數人。',
    'Hold K / right click to draw and aim (standing or running); a full draw pierces a line.', 'huangzhong'],
  ['爆頭：瞄準敵將頭部，傷害倍增。', 'Aim for an officer\'s head: a headshot hits far harder.', 'huangzhong'],
];

// the same on a phone: the names on the buttons (core/touch.js)
const TOUCH_TIPS = [
  ['連按「輕」打出完整連擊，連擊中按「蓄」接蓄力技。', 'Tap Light for the full combo; tap Charge mid-combo for a charge attack.'],
  ['無雙槽滿時按「無雙」，發動無雙亂舞。', 'When the gold gauge is full, tap Musou to unleash it.'],
  ['按「閃」閃避，翻滾瞬間刀槍不入。', 'Dodge slips through a blow: nothing hits you in the roll.'],
  ['在畫面右側滑動手指，轉動視角。', 'Drag a finger on the right side to turn the camera.'],
  ['長按「蓄」拉弓瞄準，放開即射；滿弓可貫穿數人。', 'Hold Charge to draw and aim, let go to shoot; a full draw pierces a line.', 'huangzhong'],
  TIPS[6],
];

export function createLoading(el) {
  el.innerHTML = `
    <div class="l-art"></div><div class="l-embers"></div><div class="l-veil"></div>
    <section class="l-main">
      <p class="l-ch"><b></b><small></small></p>
      <div class="l-name"><h1></h1><i class="l-seal"></i></div>
      <p class="l-en"></p>
      <p class="l-line"><b></b><small></small></p>
    </section>
    <footer class="l-foot">
      <p class="l-tip"><span>心得</span><b></b><small></small></p>
      <div class="l-prog"><p class="l-state"><b></b><small></small></p><div class="l-bar"><div class="l-fill"><i></i></div></div></div>
    </footer>`;
  const $ = (s) => el.querySelector(s), bar = $('.l-bar');
  const state = (zh, en) => { $('.l-state b').textContent = zh; $('.l-state small').textContent = en; };
  return {
    enter(c) {
      const ch = CHARS[c.char] || CHARS.zhaoyun, [zh, en] = modeLabel(c);
      el.style.setProperty('--acc', ch.accent);
      $('.l-art').style.backgroundImage = c.art ? `url("${c.art}")` : 'none';
      el.classList.remove('ready'); replay(el, 'in');
      const d = difficulty();
      $('.l-ch b').textContent = c.mode === 'tutorial' ? zh : `${zh}・${d.zh}`;
      $('.l-ch small').textContent = c.mode === 'tutorial' ? en : `${en} · ${d.en}`;
      $('.l-name h1').textContent = ch.name.zh; $('.l-seal').textContent = ch.seal;
      $('.l-en').textContent = `${ch.name.en} · ${ch.title.en}`;
      $('.l-line b').textContent = ch.lines.intro.zh; $('.l-line small').textContent = ch.lines.intro.en;
      const all = touching() ? TOUCH_TIPS : TIPS, tips = all.filter((t) => !t[2] || t[2] === ch.id);
      const t = c.mode === 'tutorial' ? all[0] : tips[Math.floor(Math.random() * tips.length)];   // UI only, not the sim
      $('.l-tip b').textContent = t[0]; $('.l-tip small').textContent = t[1];
      state('出陣準備', 'Marshalling the army');           // first stage label; deploy() then climbs 點將 → 佈陣 → 整軍備戰
      this.progress(0.06);
      // Preload hero lines + upcoming prologue narration + opening battle lines while deploying
      const pre = [[ch.id, ch.lines.intro.en], [ch.id, ch.lines.musouEnd.en]];
      if (c.mode === 'story' || c.mode === 'trial') {
        const C = chapter(c.ch);
        if (c.mode === 'story' && !c.retry && C.PROLOGUE) {
          for (const p of C.PROLOGUE) {
            const v = p[ch.id] || p;
            if (v?.en) pre.push(['narrator', v.en]);
          }
        }
        const ally = C.CH.ally?.[ch.id];
        let count = 0;
        for (const b of C.BEATS || []) {
          for (const l of b.say || []) {
            const pick = l[ch.id], enLine = pick ? pick[1] : l.en;
            if (!enLine) continue;
            const who = l.who === 'hero' ? ch.id : l.who === 'ally' ? ally : l.who;
            pre.push([who, enLine]);
            if (++count >= 8) break;
          }
          if (count >= 8) break;
        }
      }
      preloadVoices(pre);
    },
    exit() {},
    /** p 0..1 plus the stage's label: real set-up stages (main.js deploy). */
    progress(p, zh, en) { bar.style.setProperty('--p', Math.max(0, Math.min(1, p)).toFixed(4)); if (zh) state(zh, en); },
    ready() { bar.style.setProperty('--p', '1'); el.classList.add('ready'); state('出陣', 'To battle'); },
  };
}
