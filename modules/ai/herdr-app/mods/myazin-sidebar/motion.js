// Small motions, the same file as Myazin Files' views/motion.js: an opened folder's or
// group's rows fade in.
// Herdr's transition() animates only later changes of a drawn element, so whatever should
// appear is armed when it opens: drawn transparent for one frame, then made opaque, and
// Herdr animates the change natively. Unarmed, an element is simply shown, so something
// opened another way (a key, a restore) never stays invisible.
import { div } from "gpui-kit";

const pending = new Set();
const drawn = new Set();
// Each arming gets a new wrapper id: Herdr keeps a transition's last value per element, so
// a row that was there before (opaque) would only flicker from 1 to 0 and back.
const seq = new Map();
// Armed ids still animating after the flip: their wrapper must stay until the fade ends.
const live = new Set();
export const MOTION = { duration: 100, easing: "ease-out" };

// The flip waits until the transparent frame has been drawn: a frame can come later than
// one timer tick, and then there would be nothing to fade from. Given up after ~0.3 s.
export function arm(id, cx) {
  if (!cx?.timer?.after) return;
  pending.add(id);
  drawn.delete(id);
  seq.set(id, (seq.get(id) ?? 0) + 1);
  let tries = 0;
  const flip = (cx) => {
    if (!drawn.has(id) && ++tries < 20) return cx.timer.after(16, flip);
    pending.delete(id);
    drawn.delete(id);
    live.add(id);
    cx.timer.after(MOTION.duration + 60, () => live.delete(id));
    cx.notify();
  };
  cx.timer.after(16, flip);
}

// Whether `id` is armed: waiting for its first frame or still fading in. Rows wrapped only
// while armed keep their wrapper that long.
export const armed = (id) => pending.has(id) || live.has(id);

// `el` inside a wrapper that fades (and with `drop`, slides 4px down) into place. `grow`
// makes the wrapper fill a column, for a panel's body.
export function appear(el, id, { drop = false, grow = false } = {}) {
  const ready = !pending.has(id);
  if (!ready) drawn.add(id);
  const wrap = div()
    .id(`motion-${id}-${seq.get(id) ?? 0}`)
    .flex()
    .flex_col()
    .opacity(ready ? 1 : 0)
    .transition("opacity", MOTION);
  if (grow) wrap.flex_1().min_h(0).min_w(0);
  else wrap.flex_none();
  if (drop) wrap.relative().top(ready ? 0 : -4).transition("top", MOTION);
  return wrap.child(el);
}
