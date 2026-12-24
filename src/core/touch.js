// Touch controls. They write into input.js's device state the way a key or a pad does, so the sim, the training and the
// rules are the same on a phone.
//   left half    a stick that sets itself under the thumb (analog)
//   right half   drag = look, a short tap = light attack
//   buttons      輕 light · 蓄 charge (hold: aim, 黃忠) · 閃 dodge · 跳 jump · 無雙 musou (lit once a gold bar is full) · pause
// index.html shows the layer on body.touch.in-battle (fighting, not paused). body.touch also swaps the key names in the
// hints for the buttons' (kbd[data-t]) and shows .tp / hides .kb text. It follows the last thing used: a finger turns it
// on, a key or the mouse turns it off again, so a laptop with a touch screen gets both.
const BTNS = [['musou', '無雙', 'Musou'], ['jump', '跳', 'Jump'], ['dodge', '閃', 'Dodge'], ['charge', '蓄', 'Charge'], ['attack', '輕', 'Light']];
const LOOK = [4.2, 2.6];                 // finger px → mouse px (yaw, pitch): ≈ 100° for a 180 px drag
const TAP = { ms: 220, px: 12 };

export const touching = () => document.body.classList.contains('touch');

export function createTouch(dev) {
  const root = document.createElement('div');
  root.id = 'touch';
  root.innerHTML = `<div class="tc-stick"><i></i></div>
    <div class="tc-btns">${BTNS.map(([a, zh, en]) => `<button type="button" tabindex="-1" class="tc-${a}" data-a="${a}" aria-label="${en}"><b>${zh}</b><small>${en}</small></button>`).join('')}</div>
    <button type="button" tabindex="-1" class="tc-pause" aria-label="Pause"><i></i><i></i></button>`;
  document.body.append(root);
  const stick = root.querySelector('.tc-stick'), knob = stick.firstChild;
  const use = (v) => document.body.classList.toggle('touch', v);
  use(matchMedia('(hover: none) and (pointer: coarse)').matches);

  const fingers = new Map();             // pointerId → { a } a button · { stick } · { look }
  const reach = () => stick.offsetWidth * 0.42;
  const rest = () => { dev.moveX = dev.moveY = 0; stick.classList.remove('on'); stick.style.translate = knob.style.translate = ''; };
  const press = (a, v, el) => { dev.held[a] = v; if (v) dev.latch[a] = true; el?.classList.toggle('on', v); };
  const letGo = (id) => {
    const f = fingers.get(id);
    if (!f) return;
    fingers.delete(id);
    if (f.a) press(f.a, false, f.el);
    else if (f.stick) rest();
    else if (performance.now() - f.at < TAP.ms && f.far < TAP.px) dev.latch.attack = true;
  };

  root.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    e.preventDefault();
    if (e.target.closest('.tc-pause')) return;
    root.setPointerCapture(e.pointerId);
    const el = e.target.closest('[data-a]');
    if (el) { fingers.set(e.pointerId, { a: el.dataset.a, el }); return press(el.dataset.a, true, el); }
    if (e.clientX < innerWidth * 0.45 && ![...fingers.values()].some((f) => f.stick)) {
      const r = stick.getBoundingClientRect(), half = r.width / 2;
      // under the thumb, but never cut off by the edge of the screen
      const x = Math.max(half, e.clientX), y = Math.min(innerHeight - half, Math.max(half, e.clientY));
      stick.style.translate = `${(x - r.left - half).toFixed(1)}px ${(y - r.top - half).toFixed(1)}px`;
      stick.classList.add('on');
      fingers.set(e.pointerId, { stick: true, x, y });
      return;
    }
    fingers.set(e.pointerId, { look: true, x: e.clientX, y: e.clientY, at: performance.now(), far: 0 });
  });
  root.addEventListener('pointermove', (e) => {
    const f = fingers.get(e.pointerId);
    if (!f || f.a) return;
    if (f.stick) {
      const R = reach(), dx = e.clientX - f.x, dy = e.clientY - f.y, d = Math.hypot(dx, dy), k = d > R ? R / d : 1;
      const go = d < R * 0.18 ? 0 : 1 / R;
      dev.moveX = dx * k * go; dev.moveY = -dy * k * go;
      knob.style.translate = `${(dx * k).toFixed(1)}px ${(dy * k).toFixed(1)}px`;
      return;
    }
    const dx = e.clientX - f.x, dy = e.clientY - f.y;
    f.far += Math.hypot(dx, dy); f.x = e.clientX; f.y = e.clientY;
    dev.lookX += dx * LOOK[0]; dev.lookY += dy * LOOK[1];
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) root.addEventListener(type, (e) => letGo(e.pointerId));
  root.querySelector('.tc-pause').addEventListener('click', () => dispatchEvent(new Event('blur')));   // main.js pauses on it

  // what is in use: a finger anywhere, or a game key / the mouse
  addEventListener('pointerdown', (e) => use(e.pointerType !== 'mouse'), true);
  addEventListener('keydown', () => use(false), true);
  // pause, end of the battle, a lost window: nothing stays held
  const drop = () => { for (const [id, f] of [...fingers]) { fingers.delete(id); if (f.a) press(f.a, false, f.el); } rest(); };
  addEventListener('blur', drop);
  return { drop };
}
