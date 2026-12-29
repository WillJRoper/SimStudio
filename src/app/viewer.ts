/**
 * Looking at the canvas: zooming, panning, keys and the pointer.
 *
 * Everything that comes in from the wheel, the keyboard, the mouse and fingers is handled here.
 * What moves the view is dealt with on the spot; what paints is handed on to the strokes.
 */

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

// We start fully zoomed out
app.view = fit(canvas.clientWidth, canvas.clientHeight, app.box);

/** The scale of the most zoomed-out view the canvas allows, as it is sized now. */
export const fitScale = () => fit(canvas.clientWidth, canvas.clientHeight, app.box).scale;

/**
 * Match the canvas's pixels to the size it is shown at, and keep the view inside the box.
 *
 * Called whenever the canvas changes size on the page.
 */
export function resize() {
  // Give the canvas a device pixel for each one it covers (and never none at all)
  const dpr = devicePixelRatio;
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));

  // Stay fully zoomed out through layout changes until the user moves the view.
  if (!app.moved) app.view = fit(canvas.clientWidth, canvas.clientHeight, app.box);

  // The box keeps the shape it was built with, so a reshaped canvas crops it rather than repeat it.
  app.view.scale = Math.min(app.view.scale, fitScale());
}

// Lets hear about every change in the canvas's size
new ResizeObserver(resize).observe(canvas);

/**
 * Pointer position relative to the canvas, in CSS pixels.
 *
 * @param e The event (or anything else carrying a position in the window).
 *
 * @returns The position as [x, y] from the canvas's top left corner.
 */
const local = (e: { clientX: number; clientY: number }): [number, number] => {
  const r = canvas.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};

// Wheel zooms about the cursor. Pinch on a trackpad arrives as ctrl + wheel with small deltas.
canvas.addEventListener(
  "wheel",
  (e) => {
    // The page itself must not scroll or zoom
    e.preventDefault();

    // Where is the cursor, and by how much are we zooming?
    // (a pinch's small deltas count for more than a wheel's)
    const [x, y] = local(e);
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));

    // Zoom, and note that the view is now the visitor's own
    app.moved = true;
    app.view = zoomAt(app.view, x, y, canvas.clientWidth, canvas.clientHeight, factor, app.box);
  },
  { passive: false },
);

// Pan with space + drag, middle-button drag, or two fingers. Two fingers also pinch-zoom.
/** Set while the space bar is down. */
let spaceHeld = false;

// Tapping space without dragging plays or pauses. Letters pick tools, "." steps.
/** Set once a drag has begun with space held, so letting go of space does not also press play. */
let spacePanned = false;

// A key going down: undo and redo, space, escape, step and the tool letters
addEventListener("keydown", (e) => {
  // A question on screen is answered before anything else is done.
  if (document.querySelector("dialog[open]")) return;

  // Are we typing into a box?
  // Sliders and menus hold the focus after a click but take no typing.
  const typing = e.target instanceof HTMLInputElement && e.target.type !== "range";

  // Undo or redo?
  if (!typing && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) redo();
    else void undo();
  }

  // Nothing more to do if the key belongs to a text box or comes with a modifier
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;

  // Space on a button or a list is a press of it, not of play.
  if (e.code === "Space" && (e.target as Element).closest?.("button, select, input, [role=menu]")) return;

  // Ok, the key is ours. Which one is it?
  if (e.code === "Space") {
    // Space is held: ready to pan. A fresh press has not panned yet (key repeats don't count).
    if (!spaceHeld) spacePanned = false;
    spaceHeld = true;
    canvas.classList.add("grab");
    e.preventDefault();
  } else if (e.key === "Escape") {
    // Escape calls off a drag in progress; otherwise it drops the selection, and with none it
    // closes the open panel.
    if (app.stroke) app.stroke = null;
    else if (app.selection) app.selection = null;
    else closePanel();
    showPainting();
  } else if (e.key === ".") {
    // Step, just as the button would
    $("step").click();
  } else if (!e.repeat && !app.stroke) {
    // Is it the letter of a tool? (not while one is in the middle of a stroke)
    const picked = icons.findIndex((icon) => KEYS[icon.name] === e.key.toLowerCase());
    if (picked < 0) return;

    // Ok, we have a tool. Take it in hand.
    app.activeTool = picked;
    showPainting();
  }
});

// A key coming up: only space matters, which plays or pauses if it did not pan
addEventListener("keyup", (e) => {
  if (e.code === "Space" && spaceHeld) {
    // A focused button would take the space as a press of its own.
    e.preventDefault();

    // We're done panning
    spaceHeld = false;
    canvas.classList.remove("grab");

    // Was that a tap and not a drag? Then it was play or pause.
    if (!spacePanned) $("play").click();
  }
});

// The key may come up while another window has the focus.
addEventListener("blur", () => {
  spaceHeld = false;
  canvas.classList.remove("grab");
});

/** Where each pointer now down on the canvas was last seen, in CSS pixels, by pointer id. */
const pointers = new Map<number, [number, number]>();

/** Set while the pointers down are moving the view and not painting. */
let dragging = false;

/**
 * A first finger waits this long before it paints, in case a second is on its way to pinch or pan.
 */
const TOUCH_WAIT = 120;

/** The timer running out that wait, or 0 when no finger is waiting. */
let waiting = 0;

// A press on the canvas: the start of a pan or of a stroke
canvas.addEventListener("pointerdown", (e) => {
  // A press that puts a menu away does nothing else.
  if (menuOpen() || $("links").classList.contains("open")) return;

  // Follow this pointer wherever it goes until it lifts
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, local(e));

  // Does this press move the view? Two fingers do, and so does the middle button or space + drag.
  dragging = e.pointerType === "touch" ? pointers.size >= 2 : e.button === 1 || (e.button === 0 && spaceHeld);
  if (spaceHeld) spacePanned = true;

  // One finger, or the main button, paints. A second finger turns the stroke into a pan.
  app.hover = local(e);

  // Any finger still waiting to paint is overtaken by this press
  clearTimeout(waiting);
  waiting = 0;

  // A first finger or the main button?
  if (e.pointerType === "touch" && pointers.size === 1) {
    // A first finger: give a second one a moment to arrive before we paint
    waiting = setTimeout(() => {
      waiting = 0;
      if (app.hover) beginStroke(app.hover);
    }, TOUCH_WAIT);
  } else if (e.pointerType !== "touch" && e.button === 0 && !spaceHeld) beginStroke(app.hover);
  else app.stroke = null;
});

// The pointer moving: the position readout, the stroke in progress, and panning and pinching
canvas.addEventListener("pointermove", (e) => {
  // Say where in the world the pointer is
  const now = local(e);
  const [wx, wy] = screenToWorld(app.view, now[0], now[1], canvas.clientWidth, canvas.clientHeight, app.box);
  $("status-xy").innerHTML = `${keyed("x", app.units.tell("length", wx, 3))} ${keyed("y", app.units.tell("length", wy, 3))}`;

  // Keep the hover, the readouts under it and any stroke up with the pointer
  app.hover = now;
  probe();
  if (app.stroke) app.stroke.at = now;

  // Nothing more to do if this pointer is not down
  const before = pointers.get(e.pointerId);
  if (!before) return;
  pointers.set(e.pointerId, now);

  // Nothing more to do if we are not moving the view
  if (!dragging) return;
  app.moved = true;

  // Two fingers or one pointer?
  if (pointers.size === 2) {
    // The other finger has not moved in this event, so the pinch is about it.
    const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)![1];

    /**
     * How far a point is from the other finger.
     *
     * @param p The point, in CSS pixels.
     *
     * @returns The distance in CSS pixels.
     */
    const dist = (p: [number, number]) => Math.hypot(p[0] - other[0], p[1] - other[1]);

    // The view goes with the midpoint of the two fingers, which moves half as far as this one
    app.view = pan(app.view, (now[0] - before[0]) / 2, (now[1] - before[1]) / 2, canvas.clientWidth, canvas.clientHeight, app.box);

    // And it zooms about that midpoint by how much the fingers have spread or closed
    const mid: [number, number] = [(now[0] + other[0]) / 2, (now[1] + other[1]) / 2];
    if (dist(before) > 0) app.view = zoomAt(app.view, mid[0], mid[1], canvas.clientWidth, canvas.clientHeight, dist(now) / dist(before), app.box);
  } else {
    // One pointer: the view goes with it
    app.view = pan(app.view, now[0] - before[0], now[1] - before[1], canvas.clientWidth, canvas.clientHeight, app.box);
  }
});

/**
 * A pointer lifting off the canvas, or being taken away: end its stroke and forget it.
 *
 * @param e The pointer event that lifted or cancelled it.
 */
const release = (e: PointerEvent) => {
  // A tap lifted before its wait was up still counts as a press.
  if (waiting && app.hover) {
    clearTimeout(waiting);
    waiting = 0;
    beginStroke(app.hover);
  }

  // Finish the stroke, if we have one
  if (app.stroke) endStroke();

  // A finger or a pen that has lifted is not hovering anywhere (a mouse still is)
  if (e.pointerType !== "mouse") app.hover = null;

  // Forget the pointer. With fewer than two left, we're done moving the view.
  pointers.delete(e.pointerId);
  if (pointers.size < 2) dragging = false;
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);

// Off the canvas the pointer is over nothing
canvas.addEventListener("pointerleave", () => (app.hover = null));

/** The ruler in the corner of the canvas: a round length, about a tenth of the view across. */
export function showRuler() {
  // What unit suits a length of 120 pixels at this zoom, and how long is that in it at most?
  const { label, per } = app.units.of("length", 120 * app.view.scale);
  const most = 120 * app.view.scale * per;

  // Round down to the nearest 1, 2 or 5 times a power of ten
  const power = 10 ** Math.floor(Math.log10(most));
  const round = [5, 2, 1].find((lead) => lead * power <= most)! * power;

  // Draw the ruler that long, and label it (a bare number when there are no real units)
  const ruler = $("ruler");
  ruler.style.width = `${round / per / app.view.scale}px`;
  ruler.textContent = label ? `${compact(round)} ${label}` : compact(round);
}
