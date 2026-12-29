// Looking at the canvas: zooming, panning, keys and the pointer.

import icons from "../../design/icons.json";
import { $, keyed } from "../ui/dom";
import { menuOpen } from "../ui/menu";
import { compact } from "../units";
import { fit, pan, screenToWorld, zoomAt } from "../view";
import { app, canvas } from "./state";
import { closePanel } from "./panels";
import { KEYS, showPainting } from "./tools";
import { beginStroke, endStroke } from "./strokes";
import { probe, redo, undo } from "./rewind";

// --- Viewer ----------------------------------------------------------------

app.view = fit(canvas.clientWidth, canvas.clientHeight, app.box);
export const fitScale = () => fit(canvas.clientWidth, canvas.clientHeight, app.box).scale;

export function resize() {
  const dpr = devicePixelRatio;
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  // Stay fully zoomed out through layout changes until the user moves the view.
  if (!app.moved) app.view = fit(canvas.clientWidth, canvas.clientHeight, app.box);
  // The box keeps the shape it was built with, so a reshaped canvas crops it rather than repeat it.
  app.view.scale = Math.min(app.view.scale, fitScale());
}
new ResizeObserver(resize).observe(canvas);

// Pointer position relative to the canvas, in CSS pixels.
const local = (e: { clientX: number; clientY: number }): [number, number] => {
  const r = canvas.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};

// Wheel zooms about the cursor. Pinch on a trackpad arrives as ctrl + wheel with small deltas.
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const [x, y] = local(e);
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    app.moved = true;
    app.view = zoomAt(app.view, x, y, canvas.clientWidth, canvas.clientHeight, factor, app.box);
  },
  { passive: false },
);

// Pan with space + drag, middle-button drag, or two fingers. Two fingers also pinch-zoom.
let spaceHeld = false;
// Tapping space without dragging plays or pauses. Letters pick tools, "." steps.
let spacePanned = false;
addEventListener("keydown", (e) => {
  // A question on screen is answered before anything else is done.
  if (document.querySelector("dialog[open]")) return;
  // Sliders and menus hold the focus after a click but take no typing.
  const typing = e.target instanceof HTMLInputElement && e.target.type !== "range";
  if (!typing && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) redo();
    else void undo();
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  // Space on a button or a list is a press of it, not of play.
  if (e.code === "Space" && (e.target as Element).closest?.("button, select, input, [role=menu]")) return;
  if (e.code === "Space") {
    if (!spaceHeld) spacePanned = false;
    spaceHeld = true;
    canvas.classList.add("grab");
    e.preventDefault();
  } else if (e.key === "Escape") {
    // Escape calls off a drag in progress; otherwise it drops the selection, and with none it closes the open panel.
    if (app.stroke) app.stroke = null;
    else if (app.selection) app.selection = null;
    else closePanel();
    showPainting();
  } else if (e.key === ".") {
    $("step").click();
  } else if (!e.repeat && !app.stroke) {
    const picked = icons.findIndex((icon) => KEYS[icon.name] === e.key.toLowerCase());
    if (picked < 0) return;
    app.activeTool = picked;
    showPainting();
  }
});
addEventListener("keyup", (e) => {
  if (e.code === "Space" && spaceHeld) {
    // A focused button would take the space as a press of its own.
    e.preventDefault();
    spaceHeld = false;
    canvas.classList.remove("grab");
    if (!spacePanned) $("play").click();
  }
});
// The key may come up while another window has the focus.
addEventListener("blur", () => {
  spaceHeld = false;
  canvas.classList.remove("grab");
});

const pointers = new Map<number, [number, number]>();
let dragging = false;

/** A first finger waits this long before it paints, in case a second is on its way to pinch or pan. */
const TOUCH_WAIT = 120;
let waiting = 0;
canvas.addEventListener("pointerdown", (e) => {
  // A press that puts a menu away does nothing else.
  if (menuOpen() || $("links").classList.contains("open")) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, local(e));
  dragging = e.pointerType === "touch" ? pointers.size >= 2 : e.button === 1 || (e.button === 0 && spaceHeld);
  if (spaceHeld) spacePanned = true;
  // One finger, or the main button, paints. A second finger turns the stroke into a pan.
  app.hover = local(e);
  clearTimeout(waiting);
  waiting = 0;
  if (e.pointerType === "touch" && pointers.size === 1) {
    waiting = setTimeout(() => {
      waiting = 0;
      if (app.hover) beginStroke(app.hover);
    }, TOUCH_WAIT);
  } else if (e.pointerType !== "touch" && e.button === 0 && !spaceHeld) beginStroke(app.hover);
  else app.stroke = null;
});

canvas.addEventListener("pointermove", (e) => {
  const now = local(e);
  const [wx, wy] = screenToWorld(app.view, now[0], now[1], canvas.clientWidth, canvas.clientHeight, app.box);
  $("status-xy").innerHTML = `${keyed("x", app.units.tell("length", wx, 3))} ${keyed("y", app.units.tell("length", wy, 3))}`;

  app.hover = now;
  probe();
  if (app.stroke) app.stroke.at = now;

  const before = pointers.get(e.pointerId);
  if (!before) return;
  pointers.set(e.pointerId, now);
  if (!dragging) return;
  app.moved = true;

  if (pointers.size === 2) {
    // The other finger has not moved in this event, so the pinch is about it.
    const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)![1];
    const dist = (p: [number, number]) => Math.hypot(p[0] - other[0], p[1] - other[1]);
    app.view = pan(app.view, (now[0] - before[0]) / 2, (now[1] - before[1]) / 2, canvas.clientWidth, canvas.clientHeight, app.box);
    const mid: [number, number] = [(now[0] + other[0]) / 2, (now[1] + other[1]) / 2];
    if (dist(before) > 0) app.view = zoomAt(app.view, mid[0], mid[1], canvas.clientWidth, canvas.clientHeight, dist(now) / dist(before), app.box);
  } else {
    app.view = pan(app.view, now[0] - before[0], now[1] - before[1], canvas.clientWidth, canvas.clientHeight, app.box);
  }
});

const release = (e: PointerEvent) => {
  // A tap lifted before its wait was up still counts as a press.
  if (waiting && app.hover) {
    clearTimeout(waiting);
    waiting = 0;
    beginStroke(app.hover);
  }
  if (app.stroke) endStroke();
  if (e.pointerType !== "mouse") app.hover = null;
  pointers.delete(e.pointerId);
  if (pointers.size < 2) dragging = false;
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);
canvas.addEventListener("pointerleave", () => (app.hover = null));

/** The ruler in the corner of the canvas: a round length, about a tenth of the view across. */
export function showRuler() {
  const { label, per } = app.units.of("length", 120 * app.view.scale);
  const most = 120 * app.view.scale * per;
  const power = 10 ** Math.floor(Math.log10(most));
  const round = [5, 2, 1].find((lead) => lead * power <= most)! * power;
  const ruler = $("ruler");
  ruler.style.width = `${round / per / app.view.scale}px`;
  ruler.textContent = label ? `${compact(round)} ${label}` : compact(round);
}
